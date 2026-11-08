import { ServiceUnavailableException } from '@nestjs/common';
import { ReportTranslationService } from './report-translation.service';

function makeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    mget: jest.fn(async (keys: string[]) =>
      keys.map((k) => store.get(k) ?? null),
    ),
    pipeline: jest.fn(() => {
      const ops: Array<[string, string]> = [];
      const p = {
        set: (k: string, v: string) => {
          ops.push([k, v]);
          return p;
        },
        exec: async () => {
          ops.forEach(([k, v]) => store.set(k, v));
          return [];
        },
      };
      return p;
    }),
  };
}

describe('ReportTranslationService', () => {
  const upper = (req: { texts: string[] }) => ({
    texts: req.texts.map((t) => `EN:${t}`),
  });

  it('translates once, keeps order, and serves repeats from the cache', async () => {
    const grpc = { callTranslateTexts: jest.fn(async (r) => upper(r)) };
    const redis = makeRedis();
    const svc = new ReportTranslationService(grpc as never, redis as never);

    const first = await svc.translate('en', [
      'xin chào',
      '',
      'tốt',
      'xin chào',
    ]);
    expect(first).toEqual(['EN:xin chào', '', 'EN:tốt', 'EN:xin chào']);
    expect(grpc.callTranslateTexts).toHaveBeenCalledTimes(1);
    expect(grpc.callTranslateTexts.mock.calls[0][0].texts).toEqual([
      'xin chào',
      'tốt',
    ]);

    const second = await svc.translate('en', ['tốt']);
    expect(second).toEqual(['EN:tốt']);
    expect(grpc.callTranslateTexts).toHaveBeenCalledTimes(1);
  });

  it('caches per language', async () => {
    const grpc = { callTranslateTexts: jest.fn(async (r) => upper(r)) };
    const svc = new ReportTranslationService(
      grpc as never,
      makeRedis() as never,
    );
    await svc.translate('en', ['a']);
    await svc.translate('vi', ['a']);
    expect(grpc.callTranslateTexts).toHaveBeenCalledTimes(2);
  });

  it('works without Redis', async () => {
    const grpc = { callTranslateTexts: jest.fn(async (r) => upper(r)) };
    const svc = new ReportTranslationService(grpc as never);
    expect(await svc.translate('en', ['a'])).toEqual(['EN:a']);
  });

  it('maps an AI failure or wrong item count to 503', async () => {
    const down = new ReportTranslationService({
      callTranslateTexts: jest.fn().mockRejectedValue(new Error('down')),
    } as never);
    await expect(down.translate('en', ['a'])).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    const short = new ReportTranslationService({
      callTranslateTexts: jest.fn(async () => ({ texts: [] })),
    } as never);
    await expect(short.translate('en', ['a'])).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
