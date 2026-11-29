# 故障排查

## 页面能打开，但一直显示「正在加载模型…」

查看服务终端输出。常见原因：

1. **权重路径不对**：`GET /api/health` 返回 `ready:false`。检查 `.env` 的 `OPENVOICE_CHECKPOINTS_DIR`，确认 `converter/checkpoint.pth` 等 9 个文件齐全。
2. **Python 依赖缺失**：日志出现 `ModuleNotFoundError`。确认 `PYTHON_BIN` 指向已安装包的环境：`& <python> -c "import torch, librosa, soundfile"`。
3. **CUDA 不可用但强制指定**：把 `DEVICE` 改为 `auto` 或 `cpu`。首次在 CPU 上加载约 30–60 秒属正常现象。

## 上传音频时提示「无法识别音频格式」

上传的是浏览器不识别的容器（如某些 AAC/AMR 文件）。请转成 WAV、MP3、FLAC、OGG 或 M4A 后重试。

## 合成失败，错误码 `ENGINE_INIT`

模型文件不完整或版本不匹配。请按 README 的目录结构核对；不要混用 V1 与 V2 权重。

## 合成失败，错误码 `ValueError` / `FileNotFoundError`

多为参考音频过短或路径异常。选择 3–10 秒、单人声、无背景音乐的片段；重新上传即可生成新的文件 ID。

## 合成速度很慢

- 首次请求会加载模型，后续请求会快很多。
- CPU 模式合成 200 字文本通常需要 30 秒以上；有 NVIDIA GPU 时建议使用 CUDA 版 torch 并保持 `DEVICE=auto`。
- 可在 Web 界面「高级设置」里降低语速或缩短文本。

## 克隆声音不像参考音频

- 参考音频尽量安静、清晰、无混响；可尝试开启 `USE_VAD=true`（需额外依赖）。
- 调高「音色相似度」（tau）到 0.5–0.7；过高的值可能引入杂音。
- 中文文本请使用「中文」语言选项；英文风格只对英文生效。

## 端口被占用

修改 `.env` 的 `PORT`；确保 `HOST` 仍是 `127.0.0.1`，除非你了解局域网暴露的风险。

## 修改配置后没有生效

配置在进程启动时读取。停止服务（`Ctrl+C`）后重新启动即可。使用 `npm run setup -- --force` 可强制重新生成 `.env`。
