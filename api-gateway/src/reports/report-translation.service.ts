import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';
import { GrpcClientService } from '../grpc-client';
import type { TranslateLanguage } from './dto';

const CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
const CHUNK = 60;

/**
 * Translates AI-written report text into the viewer's language. Every text is
 * cached by hash + language, so each sentence is translated at most once for
 * all viewers; blank texts are returned as they are.
 */
@Injectable()
export class ReportTranslationService {
  private readonly logger = new Logger(ReportTranslationService.name);

  constructor(
    private readonly grpc: GrpcClientService,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  private key(language: TranslateLanguage, text: string): string {
    const hash = createHash('sha256').update(text).digest('hex');
    return `report_translation:${language}:${hash}`;
  }

  async translate(
    language: TranslateLanguage,
    texts: string[],
  ): Promise<string[]> {
    const result: string[] = [...texts];
    const pending = new Map<string, number[]>(); // text -> indexes
    texts.forEach((text, i) => {
      if (!text.trim()) return;
      pending.set(text, [...(pending.get(text) ?? []), i]);
    });
    const unique = [...pending.keys()];
    if (unique.length === 0) return result;

    const cached = await this.readCache(language, unique);
    const missing: string[] = [];
    unique.forEach((text, i) => {
      const hit = cached[i];
      if (hit !== null) {
        for (const idx of pending.get(text) ?? []) result[idx] = hit;
      } else {
        missing.push(text);
      }
    });

    for (let start = 0; start < missing.length; start += CHUNK) {
      const batch = missing.slice(start, start + CHUNK);
      let translated: string[];
      try {
        const res = await this.grpc.callTranslateTexts(
          { targetLanguage: language, texts: batch },
          { deadlineMs: 60_000, maxRetries: 0 },
        );
        translated = res.texts;
      } catch (error) {
        this.logger.warn(`Report translation failed: ${String(error)}`);
        throw new ServiceUnavailableException('Translation is unavailable');
      }
      if (translated.length !== batch.length) {
        throw new ServiceUnavailableException('Translation is unavailable');
      }
      batch.forEach((text, i) => {
        for (const idx of pending.get(text) ?? []) result[idx] = translated[i];
      });
      await this.writeCache(language, batch, translated);
    }
    return result;
  }

  private async readCache(
    language: TranslateLanguage,
    texts: string[],
  ): Promise<(string | null)[]> {
    if (!this.redis) return texts.map(() => null);
    try {
      return await this.redis.mget(texts.map((t) => this.key(language, t)));
    } catch {
      return texts.map(() => null);
    }
  }

  private async writeCache(
    language: TranslateLanguage,
    texts: string[],
    translated: string[],
  ): Promise<void> {
    if (!this.redis) return;
    try {
      const pipeline = this.redis.pipeline();
      texts.forEach((text, i) =>
        pipeline.set(
          this.key(language, text),
          translated[i],
          'EX',
          CACHE_TTL_SECONDS,
        ),
      );
      await pipeline.exec();
    } catch {
      // Cache is best effort.
    }
  }
}
