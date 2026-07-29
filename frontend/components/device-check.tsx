'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { acquireInterviewMicrophone } from '@/lib/media-constraints';
import { useI18n } from '@/lib/i18n';

export type DeviceStatus = 'idle' | 'testing' | 'ok' | 'denied';

/**
 * Live microphone test with an animated waveform so the candidate can
 * see their voice being picked up before the interview starts.
 */
export function MicWaveform({
  onResult,
}: {
  onResult: (status: DeviceStatus) => void;
}) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number>(0);
  const [active, setActive] = useState(false);
  const [level, setLevel] = useState(0);

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
    setActive(false);
  }, []);

  useEffect(() => stop, [stop]);

  async function start() {
    try {
      const stream = await acquireInterviewMicrophone();
      streamRef.current = stream;
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      // Some browsers create the context suspended when instantiated after an
      // await (user activation already consumed) — resume or the analyser
      // reports silence forever.
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => undefined);
      }
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      audioCtx.createMediaStreamSource(stream).connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      setActive(true);
      onResult('ok');

      const draw = () => {
        const canvas = canvasRef.current;
        if (!canvas) {
          // Canvas mounts on the next React commit after setActive(true) —
          // keep the loop alive instead of silently dying on the first frame.
          rafRef.current = requestAnimationFrame(draw);
          return;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        analyser.getByteTimeDomainData(data);
        const { width, height } = canvas;
        ctx.clearRect(0, 0, width, height);

        // RMS level for the "is it picking up sound" indicator
        let sum = 0;
        for (const v of data) {
          const centered = (v - 128) / 128;
          sum += centered * centered;
        }
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));

        const accent = getComputedStyle(canvas).color || '#0d9488';
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        const slice = width / data.length;
        for (let i = 0; i < data.length; i++) {
          const y = (data[i] / 255) * height;
          if (i === 0) ctx.moveTo(0, y);
          else ctx.lineTo(i * slice, y);
        }
        ctx.stroke();
        rafRef.current = requestAnimationFrame(draw);
      };
      rafRef.current = requestAnimationFrame(draw);
    } catch {
      onResult('denied');
    }
  }

  if (!active) {
    return (
      <button
        type="button"
        onClick={() => void start()}
        className="rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-surface-raised transition-colors"
      >
        {t('device.test')}
      </button>
    );
  }

  return (
    <div className="flex w-full items-center gap-3">
      <canvas
        ref={canvasRef}
        width={220}
        height={40}
        className="h-10 flex-1 rounded-md border border-border bg-surface-raised text-accent"
      />
      <div className="flex flex-col items-center gap-1">
        <div className="h-10 w-1.5 overflow-hidden rounded-full bg-muted/15">
          <div
            className="w-full rounded-full bg-success transition-[height] duration-75"
            style={{ height: `${Math.round(level * 100)}%`, marginTop: `${Math.round((1 - level) * 100)}%` }}
          />
        </div>
      </div>
      <button
        type="button"
        onClick={stop}
        className="rounded-md border border-border px-2 py-1 text-xs text-muted hover:bg-surface-raised transition-colors"
      >
        {t('device.stop')}
      </button>
    </div>
  );
}

/**
 * Camera preview rendered inside a modal so candidates can check
 * their framing before starting the interview.
 */
export function CameraTestModal({
  open,
  onClose,
  onResult,
}: {
  open: boolean;
  onClose: () => void;
  onResult: (status: DeviceStatus) => void;
}) {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 1280, height: 720 },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        onResult('ok');
      } catch {
        if (!cancelled) {
          setFailed(true);
          onResult('denied');
        }
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [open, onResult]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('device.cameraPreview')}
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-lg border border-border bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h3 className="text-sm font-medium text-foreground">{t('device.cameraPreview')}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-muted hover:bg-surface-raised hover:text-foreground transition-colors"
            aria-label={t('common.close')}
          >
            ✕
          </button>
        </div>
        <div className="aspect-video bg-black">
          {failed ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-sm text-destructive">
              {t('device.cameraUnavailable')}
            </div>
          ) : (
            <video
              ref={videoRef}
              muted
              playsInline
              className="h-full w-full -scale-x-100 object-cover"
            />
          )}
        </div>
        <div className="flex justify-end border-t border-border px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
          >
            {t('device.looksGood')}
          </button>
        </div>
      </div>
    </div>
  );
}
