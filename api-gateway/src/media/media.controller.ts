import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  CreateSegmentDto,
  CreateSignalDto,
  RequestMediaUploadDto,
} from './dto';
import {
  ReserveChunkDto,
  VerifyChunkDto,
  FinalizeManifestDto,
} from '../interviews/dto';
import { MediaService } from './media.service';
import { MediaUploadService } from './media-upload.service';

@Controller('media')
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly uploads: MediaUploadService,
  ) {}

  @Post('sessions/:sessionId/upload-url')
  requestUpload(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: RequestMediaUploadDto,
  ) {
    return this.uploads.requestUploadUrl(user.sub, sessionId, dto);
  }

  @Post('sessions/:sessionId/reserve-chunk')
  reserveChunk(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: ReserveChunkDto,
  ) {
    return this.uploads.reserveChunk(user.sub, sessionId, dto);
  }

  @Post('sessions/:sessionId/verify-chunk')
  verifyChunk(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: VerifyChunkDto,
  ) {
    return this.uploads.verifyChunk(user.sub, sessionId, dto);
  }

  @Post('sessions/:sessionId/finalize-manifest')
  finalizeManifest(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: FinalizeManifestDto,
  ) {
    return this.uploads.finalizeManifest(user.sub, sessionId, dto);
  }

  @Post('sessions/:sessionId/segments')
  createSegment(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: CreateSegmentDto,
  ) {
    return this.media.createSegment(user.sub, sessionId, dto);
  }

  @Post('sessions/:sessionId/signals')
  createSignal(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: CreateSignalDto,
  ) {
    return this.media.createSignal(user.sub, sessionId, dto);
  }

  @Get('sessions/:sessionId')
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter, Role.Admin)
  list(@CurrentUser() user: JwtPayload, @Param('sessionId') sessionId: string) {
    return this.media.listForSession(user.sub, sessionId);
  }
}
