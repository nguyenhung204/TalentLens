import { readFileSync, writeFileSync } from 'fs';

const p1 = readFileSync('fixtures/audio/hesitation_part1_16k.pcm');
const p2 = readFileSync('fixtures/audio/hesitation_part2_16k.pcm');

// 2.5 seconds of silence at 16kHz 16-bit mono (32,000 bytes/sec) = 80,000 bytes
const pause = Buffer.alloc(80000, 0);

const combined = Buffer.concat([p1, pause, p2]);
writeFileSync('fixtures/audio/audio_hesitation_16k.pcm', combined);
console.log(`Created fixtures/audio/audio_hesitation_16k.pcm: ${combined.length} bytes (duration: ${(combined.length / 32000).toFixed(2)}s)`);
