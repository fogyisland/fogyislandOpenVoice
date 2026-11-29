#!/usr/bin/env python3
"""OpenVoice inference sidecar with pluggable base speakers.

Communicates with the Node.js host over newline-delimited JSON on stdio.
Supports V1 built-in base speakers, OpenAI-compatible TTS and MeloTTS as
base speakers, OpenVoice V2 checkpoints, and watermark detection.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request
from typing import Any, Dict, Optional

VERSION = "1.1.0"

LANGUAGE_TO_MELO = {
    "en": "EN", "zh": "ZH", "es": "ES", "fr": "FR", "ja": "JP", "ko": "KR",
}
SUPPORTED_LANGUAGES = ["zh", "en", "es", "fr", "ja", "ko", "de", "ru", "it", "pt"]


def emit(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(message: str) -> None:
    sys.stderr.write(f"[engine] {message}\n")
    sys.stderr.flush()


def fail(code: str, message: str, request_id: Optional[str] = None) -> None:
    payload: Dict[str, Any] = {
        "type": "error",
        "error": {"code": code, "message": message},
    }
    if request_id is not None:
        payload["id"] = request_id
    emit(payload)


def resolve_device(requested: str) -> str:
    import torch

    cuda_available = torch.cuda.is_available()
    if requested == "auto":
        return "cuda:0" if cuda_available else "cpu"
    if requested in ("cuda", "cuda:0"):
        if not cuda_available:
            raise RuntimeError("已指定 CUDA，但当前环境没有可用的 GPU")
        return "cuda:0"
    if requested == "cpu":
        return "cpu"
    raise RuntimeError(f"不支持的 DEVICE 值：{requested}")


class Engine:
    """Owns the OpenVoice models and executes synthesis jobs."""

    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.device = resolve_device(args.device)
        self.melo_device = "cuda" if self.device.startswith("cuda") else "cpu"
        self.watermark = args.watermark
        self.use_vad = args.use_vad
        self.model_version = args.model_version
        self.models: Dict[str, Any] = {}
        self.styles: list[str] = []
        self.sample_rate = 22050
        self.version = "v1"
        self.melo_cache: Dict[str, Any] = {}
        self._load()

    def _check_files(self, pairs: list[tuple[str, str]]) -> None:
        missing = [f"{label}: {path}" for path, label in pairs if not os.path.isfile(path)]
        if missing:
            raise RuntimeError(
                "模型文件不完整，请按 README 下载并放置权重。\n" + "\n".join(f"  - {item}" for item in missing)
            )

    def _load(self) -> None:
        root = self.args.checkpoints_dir
        v2_root = self.args.v2_dir
        converter_dir = os.path.join(
            v2_root if self.model_version == "v2" else root, "converter"
        )
        converter_files = [
            (os.path.join(converter_dir, "config.json"), "转换器配置"),
            (os.path.join(converter_dir, "checkpoint.pth"), "转换器权重"),
        ]
        self._check_files(converter_files)

        source_root = os.path.abspath(self.args.source_dir)
        if source_root not in sys.path:
            sys.path.insert(0, source_root)

        import torch
        from openvoice.api import BaseSpeakerTTS, ToneColorConverter

        log(f"加载模型（version={self.model_version}, device={self.device}, torch={torch.__version__}）…")
        started = time.monotonic()

        converter = ToneColorConverter(
            os.path.join(converter_dir, "config.json"),
            device=self.device,
            enable_watermark=self.watermark,
        )
        converter.load_ckpt(os.path.join(converter_dir, "checkpoint.pth"))
        self.models["converter"] = converter
        self.version = getattr(converter, "version", self.model_version)
        self.sample_rate = int(converter.hps.data.sampling_rate)

        if self.model_version == "v1":
            en_dir = os.path.join(root, "base_speakers", "EN")
            zh_dir = os.path.join(root, "base_speakers", "ZH")
            self._check_files([
                (os.path.join(en_dir, "config.json"), "英文基础模型配置"),
                (os.path.join(en_dir, "checkpoint.pth"), "英文基础模型权重"),
                (os.path.join(en_dir, "en_default_se.pth"), "英文默认音色嵌入"),
                (os.path.join(en_dir, "en_style_se.pth"), "英文风格音色嵌入"),
                (os.path.join(zh_dir, "config.json"), "中文基础模型配置"),
                (os.path.join(zh_dir, "checkpoint.pth"), "中文基础模型权重"),
                (os.path.join(zh_dir, "zh_default_se.pth"), "中文默认音色嵌入"),
            ])
            en_tts = BaseSpeakerTTS(os.path.join(en_dir, "config.json"), device=self.device)
            en_tts.load_ckpt(os.path.join(en_dir, "checkpoint.pth"))
            zh_tts = BaseSpeakerTTS(os.path.join(zh_dir, "config.json"), device=self.device)
            zh_tts.load_ckpt(os.path.join(zh_dir, "checkpoint.pth"))
            self.models.update({
                "en_tts": en_tts,
                "zh_tts": zh_tts,
                "en_default_se": torch.load(os.path.join(en_dir, "en_default_se.pth"), map_location=self.device),
                "en_style_se": torch.load(os.path.join(en_dir, "en_style_se.pth"), map_location=self.device),
                "zh_default_se": torch.load(os.path.join(zh_dir, "zh_default_se.pth"), map_location=self.device),
            })
            speakers = getattr(en_tts.hps, "speakers", None)
            self.styles = list(speakers.keys()) if speakers else ["default"]
            self.sample_rate = int(en_tts.hps.data.sampling_rate)
        else:
            self.styles = ["default"]

        log(f"模型加载完成，用时 {time.monotonic() - started:.1f}s")
        log(f"可用基础说话人：{', '.join(self.base_providers())}")

    def base_providers(self) -> list[str]:
        providers = ["builtin"] if self.model_version == "v1" else []
        if os.environ.get("OPENAI_API_KEY", "").strip():
            providers.append("openai")
        try:
            import importlib.util

            if importlib.util.find_spec("melo") is not None:
                providers.append("melotts")
        except Exception:
            pass
        return providers

    def status(self) -> Dict[str, Any]:
        return {
            "device": self.device,
            "styles": self.styles,
            "languages": SUPPORTED_LANGUAGES,
            "baseProviders": self.base_providers(),
            "sampleRate": self.sample_rate,
            "version": self.version,
            "modelVersion": self.model_version,
            "watermark": self.watermark,
            "engineVersion": VERSION,
        }

    def _target_se(self, reference_path: str, work_dir: str):
        converter = self.models["converter"]
        if self.use_vad:
            from openvoice import se_extractor

            return se_extractor.get_se(reference_path, converter, target_dir=work_dir, vad=True)[0]
        if not os.path.isfile(reference_path):
            raise FileNotFoundError(f"参考音频不存在：{reference_path}")
        return converter.extract_se(
            [reference_path], se_save_path=os.path.join(work_dir, "reference_se.pth")
        )

    def _builtin_tts(self, text: str, language: str, style: str, speed: float, output_path: str):
        if language == "zh":
            tts_model = self.models["zh_tts"]
            source_se = self.models["zh_default_se"]
            tts_language, tts_style = "Chinese", "default"
        else:
            tts_model = self.models["en_tts"]
            source_se = (
                self.models["en_default_se"] if style == "default" else self.models["en_style_se"]
            )
            tts_language = "English"
            tts_style = style if style in self.styles else "default"
        tts_model.tts(text, output_path, speaker=tts_style, language=tts_language, speed=speed)
        return source_se

    def _openai_tts(self, text: str, speed: float, voice: str, output_path: str) -> None:
        api_key = os.environ.get("OPENAI_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("未配置 OPENAI_API_KEY，无法使用 OpenAI 基础说话人")
        base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
        model = os.environ.get("OPENAI_TTS_MODEL", "tts-1")
        voice = voice or os.environ.get("OPENAI_TTS_VOICE", "nova")
        body = json.dumps({
            "model": model,
            "voice": voice,
            "input": text,
            "speed": speed,
            "response_format": "wav",
        }).encode("utf-8")
        request = urllib.request.Request(
            f"{base_url}/audio/speech",
            data=body,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                audio_bytes = response.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"OpenAI TTS 请求失败（HTTP {exc.code}）：{detail}") from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(f"无法连接 OpenAI TTS：{exc.reason}") from exc
        if len(audio_bytes) < 1024:
            raise RuntimeError("OpenAI TTS 返回的音频过短，请检查账号与参数")
        with open(output_path, "wb") as handle:
            handle.write(audio_bytes)

    def _melotts_tts(self, text: str, language: str, speed: float, output_path: str) -> None:
        try:
            from melo.api import TTS
        except ImportError as exc:
            raise RuntimeError("未安装 MeloTTS，请先执行 pip install melotts 与 python -m unidic download") from exc
        melo_language = LANGUAGE_TO_MELO.get(language.lower())
        if melo_language is None:
            raise RuntimeError(f"MeloTTS 不支持语言：{language}")
        if melo_language not in self.melo_cache:
            log(f"加载 MeloTTS 基础说话人：{melo_language}")
            self.melo_cache[melo_language] = TTS(language=melo_language, device=self.melo_device)
        model = self.melo_cache[melo_language]
        speaker_ids = model.hps.data.spk2id
        preferred = os.environ.get("MELOTTS_SPEAKER", "").strip()
        speaker_key = preferred if preferred in speaker_ids else next(iter(speaker_ids))
        model.tts_to_file(text, speaker_ids[speaker_key], output_path, speed=speed)

    def synthesize(self, params: Dict[str, Any]) -> Dict[str, Any]:
        import soundfile

        text = str(params.get("text", "")).strip()
        language = str(params.get("language", "zh")).strip().lower()
        style = str(params.get("style", "default"))
        provider = str(params.get("baseProvider", "builtin")).strip().lower()
        voice = str(params.get("voice", ""))
        reference_path = str(params.get("referencePath", ""))
        output_path = str(params.get("outputPath", ""))
        speed = float(params.get("speed", 1.0))
        tau = float(params.get("tau", 0.3))

        if not text:
            raise ValueError("文本不能为空")
        if len(text) > 2000:
            raise ValueError("文本长度不能超过 2000 字符")
        if not language:
            raise ValueError("缺少语言参数")
        if provider not in self.base_providers():
            raise ValueError(f"基础说话人不可用：{provider}，当前可用：{', '.join(self.base_providers())}")
        if not 0.5 <= speed <= 2.0:
            raise ValueError("语速必须在 0.5 到 2.0 之间")
        if not 0.05 <= tau <= 1.0:
            raise ValueError("tau 必须在 0.05 到 1.0 之间")
        if not reference_path or not os.path.isfile(reference_path):
            raise FileNotFoundError(f"参考音频不存在：{reference_path}")
        if not output_path:
            raise ValueError("缺少输出路径")

        output_dir = os.path.dirname(output_path)
        if output_dir:
            os.makedirs(output_dir, exist_ok=True)

        work_dir = tempfile.mkdtemp(prefix="openvoice-")
        base_path = os.path.join(work_dir, "base.wav")
        try:
            log(f"开始合成：provider={provider}, language={language}, style={style}, speed={speed}")
            if provider == "builtin":
                if language not in ("zh", "en"):
                    raise ValueError("内置基础说话人仅支持 zh / en；请选择 openai 或 melotts")
                source_se = self._builtin_tts(text, language, style, speed, base_path)
            else:
                if provider == "openai":
                    self._openai_tts(text, speed, voice, base_path)
                else:
                    self._melotts_tts(text, language, speed, base_path)
                source_se = self.models["converter"].extract_se(
                    [base_path], se_save_path=os.path.join(work_dir, "source_se.pth")
                )

            target_se = self._target_se(reference_path, work_dir)
            message = str(params.get("watermarkMessage", "@OpenVoiceNode"))
            self.models["converter"].convert(
                audio_src_path=base_path,
                src_se=source_se,
                tgt_se=target_se,
                output_path=output_path,
                tau=tau,
                message=message,
            )
            duration = round(float(soundfile.info(output_path).duration), 3)
            log(f"合成完成：{output_path}（{duration}s）")
            return {
                "outputPath": output_path,
                "durationSec": duration,
                "sampleRate": self.sample_rate,
            }
        finally:
            for name in os.listdir(work_dir):
                try:
                    os.remove(os.path.join(work_dir, name))
                except OSError:
                    pass
            try:
                os.rmdir(work_dir)
            except OSError:
                pass

    def detect_watermark(self, params: Dict[str, Any]) -> Dict[str, Any]:
        import librosa
        import numpy as np
        import torch

        audio_path = str(params.get("audioPath", ""))
        if not audio_path or not os.path.isfile(audio_path):
            raise FileNotFoundError(f"待检测音频不存在：{audio_path}")
        if self.models["converter"].watermark_model is None:
            try:
                import wavmark

                self.models["converter"].watermark_model = wavmark.load_model().to(self.device)
            except ImportError as exc:
                raise RuntimeError("检测水印需要 wavmark 包：pip install wavmark") from exc

        audio, _ = librosa.load(audio_path, sr=self.sample_rate, mono=True)
        message = str(params.get("message", os.environ.get("WATERMARK_MESSAGE", "@OpenVoiceNode")))
        from openvoice import utils

        n_repeat = max(1, len(utils.string_to_bits(message)) // 32)
        detected = self.models["converter"].detect_watermark(audio, n_repeat)
        if detected == "Fail":
            return {"detected": False, "message": None}
        cleaned = "".join(character for character in str(detected) if 32 <= ord(character) < 127)
        matched = bool(cleaned) and (
            message in cleaned or cleaned in message or cleaned.startswith("@")
        )
        return {"detected": matched, "message": cleaned if matched else None}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="OpenVoice JSON-lines inference sidecar")
    parser.add_argument("--source-dir", default=os.environ.get("OPENVOICE_SOURCE_DIR", ""))
    parser.add_argument("--checkpoints-dir", default=os.environ.get("OPENVOICE_CHECKPOINTS_DIR", ""))
    parser.add_argument("--v2-dir", default=os.environ.get("OPENVOICE_V2_DIR", ""))
    parser.add_argument("--model-version", default=os.environ.get("MODEL_VERSION", "v1"))
    parser.add_argument("--device", default=os.environ.get("DEVICE", "auto"))
    parser.add_argument(
        "--watermark",
        action="store_true",
        default=os.environ.get("WATERMARK", "false").lower() == "true",
    )
    parser.add_argument(
        "--use-vad",
        action="store_true",
        default=os.environ.get("USE_VAD", "false").lower() == "true",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.source_dir or not args.checkpoints_dir:
        emit({"type": "fatal", "error": {"code": "ENGINE_CONFIG", "message": "缺少模型目录配置"}})
        return 2
    if args.model_version not in ("v1", "v2"):
        emit({"type": "fatal", "error": {"code": "ENGINE_CONFIG", "message": "MODEL_VERSION 只能是 v1 或 v2"}})
        return 2

    try:
        engine = Engine(args)
    except Exception as exc:
        log(traceback.format_exc())
        emit({"type": "fatal", "error": {"code": "ENGINE_INIT", "message": str(exc)}})
        return 3

    emit({"type": "ready", "payload": engine.status()})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as exc:
            fail("BAD_REQUEST", f"无效 JSON 请求：{exc}")
            continue

        request_id = request.get("id")
        method = request.get("method")
        params = request.get("params", {})
        try:
            if method == "synthesize":
                emit({"id": request_id, "type": "result", "payload": engine.synthesize(params)})
            elif method == "detect_watermark":
                emit({"id": request_id, "type": "result", "payload": engine.detect_watermark(params)})
            elif method == "status":
                emit({"id": request_id, "type": "result", "payload": engine.status()})
            elif method == "shutdown":
                emit({"id": request_id, "type": "result", "payload": {"ok": True}})
                break
            else:
                fail("UNKNOWN_METHOD", f"未知方法：{method}", request_id)
        except Exception as exc:
            log(traceback.format_exc())
            fail(exc.__class__.__name__, str(exc), request_id)

    return 0


if __name__ == "__main__":
    sys.exit(main())
