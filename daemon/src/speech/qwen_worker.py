"""Qwen3-TTS 상주 프로세스. qwen.ts가 띄운다. 인자: <Base 모델 폴더> <voices.json> <처음 쓸 목소리>

목소리는 기준 음성으로 정한다. 모두 적재할 때 한 번만 부호화해 두므로, 문장마다 바꿔도 모델을 다시 올리지 않는다.

표준 입출력의 NDJSON으로만 통신하고 포트나 소켓을 열지 않는다. 표준 입력이 닫히면(데몬이 죽으면) 바로 끝난다.
  받는 것: {"t":"say","id":1,"text":"…","dir":"…","max":80,"min":5,"voice":"friendly_m"}
             {"t":"cancel","id":1}  {"t":"voice","id":"calm_f"} (곧 쓸 목소리를 데워 둔다)
  보내는 것: {"t":"ready",…}  {"t":"warming"} {"t":"warmed","ms":…} (처음 쓰는 목소리를 데우는 동안)
            {"t":"part","id":1,"wav":"…","ms":…}  {"t":"done","id":1,…}
            {"t":"cancelled","id":1}  {"t":"error","id":1,"message":"…"}
max와 min은 프레임 수다(1프레임 = 80ms). 문장 안의 쉼에서 잘라 앞부분을 먼저 보낸다. whole이면 자르지 않는다.
lead(ms)가 있으면 쉼을 기다리지 않고, 그만큼 모인 뒤부터 만드는 대로 틈 없이 이어지는 조각을 보낸다.
"""
import ctypes, json, os, queue, sys, threading, time, wave

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
os.umask(0o077)
# 라이브러리가 화면에 찍는 글이 통신에 섞이지 않게 표준 출력을 따로 떼어 둔다.
OUT = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)

LANG = "korean"
TEMP, TOP_K, PENALTY, WINDOW = 0.9, 50, 1.05, 64  # generation_config.json과 라이브러리의 값
CHUNK = 4            # 이만큼 쌓일 때마다 소리로 푼다(0.32초)
SEEDS = (7, 11)      # 비정상 출력이면 다음 씨앗으로 한 번 더 만든다
QUIET_DB = 35        # 큰 소리보다 이만큼 작으면 쉼으로 본다
HOP = 240            # 10ms(24kHz)
LEAD, TAIL = 4, 20   # 남겨 둘 앞뒤 무음(10ms 단위)
SPLIT = 10           # 이만큼(100ms) 쉬면 거기서 자를 수 있다
SEAM = 6             # 앱이 다음 파일로 넘어가는 데 65ms쯤 걸린다(잰 값). 그만큼 쉼을 줄여 원래 박자를 지킨다
LONG, SHORT = 50, 30  # 말 중간의 0.5초 넘는 쉼은 0.3초로 줄인다
HOLD = 5             # 이어 보낼 때 말끝에 붙여 두는 무음
STUCK = 200          # 말한 뒤 이만큼(2초) 조용하면 끝난 것으로 본다
CACHE_MB = 128
PRIME = 4            # 미리 넣어 두는 무음 프레임

jobs: "queue.Queue[dict]" = queue.Queue()
cancelled: "set[int]" = set()


def send(**m):
    OUT.write(json.dumps(m, ensure_ascii=False) + "\n")


def read_input():
    for line in sys.stdin:
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if m.get("t") == "cancel":
            cancelled.add(m["id"])
        else:
            jobs.put(m)
    os._exit(0)  # 데몬이 끝났다. 합성 중이어도 기다리지 않는다.


threading.Thread(target=read_input, daemon=True).start()

import mlx.core as mx  # noqa: E402  적재 중에도 데몬의 죽음을 알아채도록 입력 스레드 뒤에 둔다.
import numpy as np  # noqa: E402
from pathlib import Path  # noqa: E402


class Cancelled(Exception):
    pass


class Abnormal(Exception):
    pass


def footprint_mb():
    """(지금, 최대) 물리 메모리. GPU가 쓰는 통합 메모리도 들어간다."""
    class R(ctypes.Structure):
        _fields_ = [("uuid", ctypes.c_uint8 * 16), ("v", ctypes.c_uint64 * 35)]
    r = R()
    if ctypes.CDLL("/usr/lib/libproc.dylib").proc_pid_rusage(os.getpid(), 4, ctypes.byref(r)) != 0:
        return 0, 0
    return round(r.v[7] / 1e6), round(r.v[28] / 1e6)


class Speaker:
    def __init__(self, path, voices, first):
        from mlx_audio.tts.utils import load_model
        mx.set_cache_limit(CACHE_MB << 20)
        m = self.m = load_model(Path(path))
        if m.speech_tokenizer is None or m.tokenizer is None:
            raise RuntimeError("모델 폴더가 온전하지 않음")
        from mlx_audio.utils import load_audio
        folder = os.path.dirname(voices)
        with open(voices, encoding="utf-8") as f:
            listed = json.load(f)["voices"]
        self.refs, embeds, self.primes = {}, {}, {}
        extract = m.extract_speaker_embedding
        for v in listed:
            audio = load_audio(os.path.join(folder, v["ref"]), sample_rate=m.sample_rate)
            self.refs[v["id"]] = {"ref_audio": audio, "ref_text": v["text"]}
            embeds[id(audio)] = extract(audio)
            m.extract_speaker_embedding = lambda a, *_, **__: embeds[id(a)]  # 문장마다 다시 계산하지 않는다.
            mx.eval(*m._prepare_icl_generation_inputs("네.", language=LANG, **self.refs[v["id"]])[:3])  # 부호화한 코드는 라이브러리가 기억한다.
        self.voice = first if first in self.refs else listed[0]["id"]
        m.speech_tokenizer.encoder_model = None  # 기준 음성을 부호화할 때만 쓴다(약 225MB).
        mx.clear_cache()
        self.rate = m.sample_rate
        cfg = self.cfg = m.config.talker_config
        self.eos = cfg.codec_eos_token_id
        self.banned = mx.array([i for i in range(cfg.vocab_size - 1024, cfg.vocab_size) if i != self.eos], mx.int32)
        self.frame = mx.compile(self._frame, inputs=mx.random.state, outputs=mx.random.state)

    @property
    def prime(self):
        return self.primes.get(self.voice)

    def use(self, voice):
        if voice in self.refs:
            self.voice = voice
            if voice not in self.primes:
                t0 = time.perf_counter()
                send(t="warming")
                self.warm()
                send(t="warmed", ms=round((time.perf_counter() - t0) * 1000))

    def warm(self):
        """첫 합성에만 걸리는 GPU 준비를 끝내고, 말을 시작하기 직전의 무음 프레임을 얻어 둔다.

        이 모델은 말을 꺼내기 전에 0.5~1.3초의 무음을 만든다. 모델이 직접 만든 무음을 앞에 넣어 주면 이미 쉰 것으로 보고
        바로 말하기 시작해서, 그만큼 첫 소리가 빨라진다.
        """
        self.primes[self.voice] = None
        for seed in (7, 1, 2):
            codes, audio = [], []
            try:
                for c in self.chunks("네, 바로 확인할게요.", seed, 80, lambda: None, codes):
                    audio.append(c)
            except Abnormal:
                pass  # 끝나지 않아도 앞부분의 무음은 쓸 수 있다.
            f = np.concatenate(audio)
            f = f[: len(f) // HOP * HOP].reshape(-1, HOP)
            rms = np.sqrt((f ** 2).mean(axis=1) + 1e-12)
            onset = int(np.flatnonzero(rms >= np.percentile(rms, 95) * 10 ** (-QUIET_DB / 20))[0]) // 8 - 1
            if onset >= PRIME:
                self.primes[self.voice] = mx.stack(codes[onset - PRIME:onset], axis=1)
                mx.eval(self.prime)
                break
        try:
            for _ in self.chunks("준비를 하고 있어요.", SEEDS[0], 60, lambda: None):
                pass
        except Abnormal:
            pass  # 데우는 소리는 버린다.
        mx.clear_cache()

    def inputs(self, text):
        return self.m._prepare_icl_generation_inputs(text, language=LANG, **self.refs[self.voice])

    def embed(self, codes):
        cp = self.m.talker.code_predictor
        x = self.m.talker.get_input_embeddings()(codes[:, :, 0])
        for i in range(self.cfg.num_code_groups - 1):
            x = x + cp.codec_embedding[i](codes[:, :, i + 1])
        return x

    def _frame(self, logits, hidden, recent, pad):
        """라이브러리의 한 단계(첫 코드와 나머지 15개)와 같은 계산을 한 번에 묶는다. 묶지 않으면 1.5배쯤 느리다."""
        m, talker, cp = self.m, self.m.talker, self.m.talker.code_predictor
        size = self.cfg.vocab_size  # recent의 빈칸은 size로 채운다
        seen = mx.put_along_axis(mx.zeros((1, size + 1), mx.int32), recent[None], mx.array(1, mx.int32), axis=-1)[:, :size] > 0
        lg = logits[:, -1, :]
        lg = mx.put_along_axis(lg, self.banned[None], mx.array(float("-inf"), lg.dtype), axis=-1)
        lg = mx.where(seen, mx.where(lg < 0, lg * PENALTY, lg / PENALTY), lg)
        tok = m._sample_token(lg[:, None, :], temperature=TEMP, top_k=TOP_K)
        x = talker.get_input_embeddings()(tok)
        recent = mx.concatenate([recent[1:], tok[0].astype(mx.int32)])
        toks, total, cache = [tok], x, cp.make_cache()
        x = mx.concatenate([hidden[:, -1:, :], x], axis=1)
        for i in range(self.cfg.num_code_groups - 1):
            lg, cache, _ = cp(x, cache=cache, generation_step=i)
            tok = m._sample_token(lg, temperature=TEMP, top_k=TOP_K)
            toks.append(tok)
            x = cp.codec_embedding[i](tok)
            total = total + x
        return mx.concatenate(toks, axis=1), pad + total, recent

    def chunks(self, text, seed, limit, check, keep=None):
        """소리 조각을 만드는 대로 내놓는다. 프레임마다 check()로 중단을 살핀다. keep에는 만든 코드를 남긴다."""
        m, dec = self.m, self.m.speech_tokenizer.decoder
        mx.random.seed(seed)
        x, _, pad = self.inputs(text)[:3]
        cache, codes, count = m.talker.make_cache(), [], 0
        dec.reset_streaming_state()

        def decode(codes):
            wav = dec.streaming_step(mx.transpose(mx.stack(codes, axis=1), (0, 2, 1)))
            return np.array(wav.squeeze(1)[0], np.float32)

        def step(x, recent):
            logits, hidden = m.talker(x, cache=cache)
            out = self.frame(logits, hidden, recent, pad)
            mx.async_eval(*out)
            return out

        try:
            if self.prime is not None:
                x = mx.concatenate([x, pad + self.embed(self.prime)], axis=1)
                codes = [self.prime[:, i] for i in range(PRIME)]
                decode(codes)  # 소리는 버린다. 첫 음절이 앞의 무음에 이어져 자연스럽게 시작된다.
                codes = []
            now = step(x, mx.full((WINDOW,), self.cfg.vocab_size, mx.int32))
            while True:
                check()
                after = step(now[1], now[2])  # GPU가 이번 프레임을 계산하는 동안 다음 프레임을 준비한다.
                if int(now[0][0, 0]) == self.eos:
                    break
                if count >= limit:
                    raise Abnormal(f"{limit}프레임이 지나도 끝나지 않음")
                count += 1
                codes.append(now[0])
                if keep is not None:
                    keep.append(now[0])
                now = after
                if len(codes) >= CHUNK:
                    yield decode(codes)
                    codes = []
            if codes:
                yield decode(codes)
        finally:
            dec.reset_streaming_state()

    def say(self, text, seed, limit, least, check, emit, whole=False):
        """앞뒤 무음을 줄이고, 쉬는 곳마다 잘라 emit(소리)로 넘긴다.

        말이 SPLIT만큼 끊기면 문장이 끝났는지 기다리지 않고 바로 넘긴다. 모델은 말을 마친 뒤에도 1초쯤 무음을 만들기 때문이다.
        뒤에 말이 더 나오면 다음 조각이 된다. 쉬는 시간은 다음 조각의 앞에 붙인다.
        """
        audio = np.zeros(0, np.float32)
        sent = 0        # 여기까지(틀 번호) 넘겼다
        ended = 0       # 앞 조각의 말이 끝난 곳
        self.onset = None
        t0 = time.perf_counter()
        spoken = parts = 0

        def loud_frames():
            f = audio[: len(audio) // HOP * HOP].reshape(-1, HOP)
            rms = np.sqrt((f ** 2).mean(axis=1) + 1e-12)
            return np.flatnonzero(rms > max(np.percentile(rms, 95) * 10 ** (-QUIET_DB / 20), 1e-3)), len(rms)

        def cut(a, b, loud):
            nonlocal parts, sent
            pieces, at = [], a
            for g in np.flatnonzero(np.diff(loud) > LONG):  # 조각 안의 긴 쉼
                pieces.append(audio[at * HOP: (loud[g] + 1 + SHORT // 2) * HOP])
                at = int(loud[g + 1]) - SHORT // 2
            pieces.append(audio[at * HOP: b * HOP])
            s = np.concatenate(pieces)
            n = min(HOP // 2, len(s) // 2)  # 잘린 끝에서 딱 소리가 나지 않게 5ms씩 줄인다.
            ramp = np.linspace(0, 1, n, dtype=np.float32)
            s[:n] *= ramp
            s[len(s) - n:] *= ramp[::-1]
            emit(s)
            sent, parts = b, parts + 1

        def flush(loud, size, final):
            """넘길 것이 있으면 넘긴다. 너무 짧은 소리(숨, 입소리)만 있으면 뒤와 합친다."""
            nonlocal spoken, ended
            new = loud[loud >= sent]
            if len(new) < (3 if final else 25):
                return
            spoken += len(new)
            if parts == 0:
                start = max(0, new[0] - LEAD)
            else:
                gap = new[0] - ended
                rest = (gap if gap <= LONG else SHORT) - (sent - ended) - SEAM
                start = max(sent, new[0] - max(rest, 1))
            ended = int(new[-1]) + 1
            cut(int(start), int(min(ended + (TAIL if final else SPLIT), size)), new)

        for c in self.chunks(text, seed, limit, check):
            audio = np.concatenate([audio, c])
            loud, size = loud_frames()
            if len(loud) == 0:
                continue
            if self.onset is None:
                self.onset = round((time.perf_counter() - t0) * 1000)
            tail = size - 1 - loud[-1]
            if tail >= STUCK:
                break
            if tail >= SPLIT and not whole:
                flush(loud, size, False)
        if len(audio) >= HOP:
            flush(*loud_frames(), True)
        self.audio_ms = round(len(audio) / self.rate * 1000)
        if spoken < least * 8:  # 1프레임 = 10ms 틀 8개
            raise Abnormal(f"너무 짧음: {spoken * 10}ms")


    def stream(self, text, seed, limit, least, check, emit, lead):
        """앞뒤 무음과 긴 쉼만 줄이고, 만드는 대로 넘긴다. 조각을 그대로 이으면 끊김 없는 한 소리가 된다."""
        audio, sent, ended, spoken, begun = np.zeros(0, np.float32), 0, 0, 0, False
        self.onset, t0 = None, time.perf_counter()
        ramp = np.linspace(0, 1, HOP // 2, dtype=np.float32)

        def push(upto, new, last):
            nonlocal sent, ended, spoken, begun
            at, pieces = sent, []
            for f in new:
                if begun and f - ended > LONG:
                    # 쉼의 앞쪽은 이미 넘겼거나 여기서 넘기고, 합쳐서 SHORT만 남긴다.
                    pieces.append(audio[at * HOP: max(at, ended + HOLD) * HOP])
                    at = max(at, int(f) - (SHORT - HOLD))
                ended, begun = int(f) + 1, True
            pieces.append(audio[at * HOP: upto * HOP])
            s = np.concatenate(pieces)
            if sent == first:
                s[: len(ramp)] *= ramp
            if last:
                s[len(s) - len(ramp):] *= ramp[::-1]
            spoken, sent = spoken + len(new), upto
            emit(s)

        first = -1
        loud = np.zeros(0, int)
        for c in self.chunks(text, seed, limit, check):
            audio = np.concatenate([audio, c])
            f = audio[: len(audio) // HOP * HOP].reshape(-1, HOP)
            rms = np.sqrt((f ** 2).mean(axis=1) + 1e-12)
            size, loud = len(rms), np.flatnonzero(rms > max(np.percentile(rms, 95) * 10 ** (-QUIET_DB / 20), 1e-3))
            if len(loud) == 0:
                continue
            if self.onset is None:
                self.onset = round((time.perf_counter() - t0) * 1000)
            if size - 1 - loud[-1] >= STUCK:
                break
            if first < 0:
                start = max(0, int(loud[0]) - LEAD)
                if (loud[-1] + 1 - start) * 10 < lead:
                    continue
                first = sent = start
            upto = min(size, int(loud[-1]) + 1 + HOLD)  # 조용해지면 말이 이어질 때까지 붙잡아 둔다.
            new = loud[loud >= sent]
            if len(new) > 0 and upto - sent >= 8:
                push(upto, new, False)
        if len(loud) > 0:
            if first < 0:
                first = sent = max(0, int(loud[0]) - LEAD)
            upto = min(size, int(loud[-1]) + 1 + TAIL)
            if upto > sent:
                push(upto, loud[loud >= sent], True)
        self.audio_ms = round(len(audio) / self.rate * 1000)
        if spoken < least * 8:
            raise Abnormal(f"너무 짧음: {spoken * 10}ms")


def write_wav(path, audio, rate):
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(rate))
        w.writeframes(pcm.tobytes())


def handle(sp, job):
    i, t0, wavs = job["id"], time.perf_counter(), []

    def check():
        if i in cancelled:
            raise Cancelled

    def emit(audio):
        check()
        p = os.path.join(job["dir"], f"qwen-{os.getpid()}-{i}-{len(wavs)}.wav")
        write_wav(p, audio, sp.rate)
        wavs.append(p)
        send(t="part", id=i, wav=p, ms=round((time.perf_counter() - t0) * 1000), audioMs=round(len(audio) / sp.rate * 1000))

    try:
        sp.use(job.get("voice"))
        for n, seed in enumerate([job["seed"]] if "seed" in job else SEEDS):
            try:
                if job.get("lead") and not job.get("whole"):
                    sp.stream(job["text"], seed, job["max"], job["min"], check, emit, job["lead"])
                else:
                    sp.say(job["text"], seed, job["max"], job["min"], check, emit, job.get("whole", False))
                break
            except Abnormal as e:
                print(f"비정상 출력({n + 1}번째): {e}", file=sys.stderr, flush=True)
                if wavs or "seed" in job or n + 1 == len(SEEDS):
                    raise
        send(t="done", id=i, ms=round((time.perf_counter() - t0) * 1000), audioMs=sp.audio_ms, onsetMs=sp.onset, mem=footprint_mb())
    except Cancelled:
        send(t="cancelled", id=i)
    except Exception as e:  # 이 문장만 실패로 알리고 계속한다.
        send(t="error", id=i, message=f"{type(e).__name__}: {e}")
    finally:
        cancelled.discard(i)
        mx.clear_cache()


def main():
    t0 = time.perf_counter()
    try:
        sp = Speaker(*sys.argv[1:4])
        sp.warm()
    except Exception as e:
        send(t="fatal", message=f"{type(e).__name__}: {e}")
        os._exit(1)
    send(t="ready", ms=round((time.perf_counter() - t0) * 1000), mem=footprint_mb())
    while True:
        job = jobs.get()
        if job["t"] == "voice":
            sp.use(job["id"])
        else:
            handle(sp, job)


if __name__ == "__main__":
    main()
