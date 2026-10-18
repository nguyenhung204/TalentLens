import { isPlatformAdmin } from '../reports/admin-report-access';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  CreateSegmentDto,
  CreateSignalDto,
  ProctorEventsBatchDto,
  RequestMediaUploadDto,
  ReserveMediaChunkDto,
} from './dto';
import { VerifyChunkDto, FinalizeManifestDto } from '../interviews/dto';
import { MediaService } from './media.service';
import { MediaUploadService } from './media-upload.service';
import { ProctoringEventsService } from './proctoring-events.service';

@Controller('media')
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly uploads: MediaUploadService,
    private readonly proctoring: ProctoringEventsService,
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
    @Body() dto: ReserveMediaChunkDto,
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

  /** Episodic proctoring evidence (contract P3), idempotent per clientEventId. */
  @Post('sessions/:sessionId/proctor-events')
  @HttpCode(HttpStatus.OK)
  createProctorEvents(
    @CurrentUser() user: JwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() dto: ProctorEventsBatchDto,
  ) {
    return this.proctoring.ingest(user.sub, sessionId, dto);
  }

  @Get('sessions/:sessionId')
  @UseGuards(RolesGuard)
  @Roles(Role.Recruiter, Role.Admin)
  list(@CurrentUser() user: JwtPayload, @Param('sessionId') sessionId: string) {
    return this.media.listForSession(user.sub, sessionId, {
      platformAdmin: isPlatformAdmin(user),
    });
  }
}
