# 架构说明

## 分层

```text
浏览器（原生 ES Modules）
   │  REST / JSON
   ▼
Node.js 24 LTS 服务（TypeScript，仅内置模块）
   ├── HTTP 路由与静态资源      server.ts
   ├── 单 worker 任务队列       job-manager.ts
   ├── 音色/产物存储            voice-library.ts
   └── 子进程客户端             engine-client.ts
   │  newline-delimited JSON over stdin/stdout
   ▼
Python 推理子进程（torch / librosa / soundfile）
   └── MyShell OpenVoice: BaseSpeakerTTS + ToneColorConverter
```

## 为什么用 stdio JSON-lines 而不是 HTTP

- 不需要额外端口、CORS 或进程间鉴权；子进程只被父进程 spawn，天然隔离。
- Node 侧按 `id` 关联请求与响应，天然支持超时与取消；Python 侧是单线程循环，模型只加载一次。
- `ready` 消息携带模型能力（设备、采样率、可用风格），前端据此动态渲染。

协议消息示例：

```json
{"type":"ready","payload":{"device":"cuda:0","styles":["default","sad"],"sampleRate":22050,"version":"v1","engineVersion":"1.0.0"}}
{"id":"uuid","method":"synthesize","params":{"text":"你好","language":"zh","style":"default","referencePath":"D:/.../a.wav","outputPath":"D:/.../out.wav","speed":1,"tau":0.3,"watermarkMessage":"@OpenVoiceNode"}}
{"id":"uuid","type":"result","payload":{"outputPath":"D:/.../out.wav","durationSec":2.4,"sampleRate":22050}}
{"id":"uuid","type":"error","error":{"code":"ValueError","message":"..."}}
```

## 任务模型

`POST /api/synthesize` 只做校验和入队，立即返回 `jobId`。单个 worker 顺序执行：

1. `queued` → `running`（准备参考音色）
2. 调用 Python `synthesize`，期间状态为 `running`
3. `succeeded`（附带音频 URL）或 `failed`（附带稳定错误码）

前端每 600 ms 轮询 `/api/jobs/:id`，因此长文本合成不会卡住浏览器请求。

## 安全边界

- 服务默认绑定 `127.0.0.1`；公网部署需自行配置 TLS 与鉴权。
- 所有用户可控路径都经过 `safeResolve` 校验，禁止目录穿越。
- 上传文件按 magic bytes 判定扩展名，限制大小（默认 20 MB）。
- 音频输出文件名由服务端生成的 UUID 决定，不接受客户端指定。
- 静态资源只从 `web/` 目录提供。

## 基础说话人与模型版本

- `builtin`：V1 的 EN/ZH VITS 基础说话人，支持 9 种英文风格。
- `openai`：调用 OpenAI 兼容的 `/v1/audio/speech` 生成基础语音，再从该音频提取 `source_se`，因此可合成任意语言；通过 `OPENAI_API_KEY` / `OPENAI_BASE_URL` 配置。
- `melotts`：使用 MyShell MeloTTS 作为基础说话人，支持 en/es/fr/zh/ja/ko；需安装 `melotts` 与 unidic 词典。
- `MODEL_VERSION=v2` 时转换器从 `ModelV2/` 加载，配合 `openai`/`melotts` 基础说话人；V1 的 EN/ZH VITS 不再需要。

## 已知限制

- 参考音频处理默认不做 VAD 切分；噪声较大的录音可设置 `USE_VAD=true` 并安装 `whisper-timestamped`、`pydub`、`faster-whisper`。
- MeloTTS 需要在 Python 环境单独安装；未安装时该 provider 不会出现在健康接口与界面下拉框中。
- Python 子进程崩溃后任务会失败，但 Node 服务本身不退出；重启服务即可重新加载模型。
