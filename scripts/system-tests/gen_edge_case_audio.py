import io
import wave
import subprocess
import ai_service_pb2 as pb2
from audio.synthesis import TTSService

tts = TTSService()

samples = [
    ("hesitation_part1", "Tôi có kinh nghiệm lập trình backend với NodeJS và Docker.", "vi"),
    ("hesitation_part2", "Ngoài ra tôi đã từng thiết kế hệ thống cơ sở dữ liệu PostgreSQL chịu tải cao.", "vi"),
    ("mic_check", "Alo alo một hai ba bốn test mic can you hear me.", "vi"),
    ("regional_tech", "Dạ thưa anh em chuyên mần backend với Go và Redis hồi trước em có dựng cụm Kubernetes chạy trên AWS nữa nè.", "vi"),
]

for name, text, lang in samples:
    print(f"Generating {name} ({lang}): {text[:40]}...")
    chunks = list(tts.generate(pb2.TTSRequest(text=text, voice_id=lang, session_id=f"bench_{name}")))
    
    frames = []
    sample_rate = 24000
    for c in chunks:
        with io.BytesIO(c.data) as bio:
            with wave.open(bio, 'rb') as w:
                sample_rate = w.getframerate()
                nchannels = w.getnchannels()
                sampwidth = w.getsampwidth()
                frames.append(w.readframes(w.getnframes()))

    wav_path = f"/tmp/{name}.wav"
    pcm_path = f"/tmp/{name}_16k.pcm"
    with wave.open(wav_path, 'wb') as out_w:
        out_w.setnchannels(nchannels)
        out_w.setsampwidth(sampwidth)
        out_w.setframerate(sample_rate)
        out_w.writeframes(b''.join(frames))

    subprocess.run([
        'ffmpeg', '-y', '-i', wav_path,
        '-ar', '16000', '-ac', '1', '-f', 's16le', pcm_path
    ], check=True)
    print(f"Generated {pcm_path}")

print("All edge case audio samples generated!")
