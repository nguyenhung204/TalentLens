import io
import wave
import subprocess
import ai_service_pb2 as pb2
from audio.synthesis import TTSService

tts = TTSService()

# 1. English
print("Generating EN audio...")
text_en = "I am the candidate interviewing for the software engineering role. I have extensive experience building scalable microservices with NodeJS and PostgreSQL databases."
chunks_en = list(tts.generate(pb2.TTSRequest(text=text_en, voice_id="en", session_id="bench_en")))

frames_en = []
sample_rate_en = 22050
for c in chunks_en:
    with io.BytesIO(c.data) as bio:
        with wave.open(bio, 'rb') as w:
            sample_rate_en = w.getframerate()
            nchannels_en = w.getnchannels()
            sampwidth_en = w.getsampwidth()
            frames_en.append(w.readframes(w.getnframes()))

with wave.open('/tmp/audio_en_combined.wav', 'wb') as out_w:
    out_w.setnchannels(nchannels_en)
    out_w.setsampwidth(sampwidth_en)
    out_w.setframerate(sample_rate_en)
    out_w.writeframes(b''.join(frames_en))

subprocess.run([
    'ffmpeg', '-y', '-i', '/tmp/audio_en_combined.wav',
    '-ar', '16000', '-ac', '1', '-f', 's16le', '/tmp/audio_en_16k.pcm'
], check=True)
print("EN audio written to /tmp/audio_en_16k.pcm")

# 2. Vietnamese
print("Generating VI audio...")
text_vi = "Tôi là ứng viên tham gia phỏng vấn vị trí kỹ sư phần mềm. Tôi có năm năm kinh nghiệm phát triển hệ thống backend với NodeJS và cơ sở dữ liệu PostgreSQL."
chunks_vi = list(tts.generate(pb2.TTSRequest(text=text_vi, voice_id="vi", session_id="bench_vi")))

frames_vi = []
sample_rate_vi = 24000
for c in chunks_vi:
    with io.BytesIO(c.data) as bio:
        with wave.open(bio, 'rb') as w:
            sample_rate_vi = w.getframerate()
            nchannels_vi = w.getnchannels()
            sampwidth_vi = w.getsampwidth()
            frames_vi.append(w.readframes(w.getnframes()))

with wave.open('/tmp/audio_vi_combined.wav', 'wb') as out_w:
    out_w.setnchannels(nchannels_vi)
    out_w.setsampwidth(sampwidth_vi)
    out_w.setframerate(sample_rate_vi)
    out_w.writeframes(b''.join(frames_vi))

subprocess.run([
    'ffmpeg', '-y', '-i', '/tmp/audio_vi_combined.wav',
    '-ar', '16000', '-ac', '1', '-f', 's16le', '/tmp/audio_vi_16k.pcm'
], check=True)
print("VI audio written to /tmp/audio_vi_16k.pcm")
