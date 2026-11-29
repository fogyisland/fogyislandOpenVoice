# OpenVoice Node · 本地声音克隆工作台

把 [MyShell OpenVoice](https://github.com/myshell-ai/OpenVoice) 改造成一个**可在本地一键部署的 Node.js 应用**：Node.js LTS 负责 HTTP 服务、任务队列与 Web 体验；原项目的 PyTorch 模型作为**本地推理子进程**保留。无需 Gradio、无需公网、无需数据库，所有音频都留在这台机器上。

> **两种推理模式**：默认 `python` 模式用随项目附带的模型 + Python 子进程（开箱即用，保留内置中英文与 9 种风格）；`onnx` 模式用 `onnxruntime-node` 在 Node 内直接推理，**运行时完全不需要 Python**，但基础语音需要 OpenAI 兼容 TTS 接口。详见下方「纯 Node 模式（ONNX）」。

两个页面对应两种模式，启动时两个引擎会同时预加载；页面右上角的 **Python / Node.js Toggle 开关**可在两者间即时切换（无需跳转或刷新），地址栏同步更新：

| 页面 | 地址 | 模式 |
| --- | --- | --- |
| Python 模式 | <http://127.0.0.1:4877/> | 内置模型 / 全部能力（含水印检测） |
| 纯 Node.js 模式 | <http://127.0.0.1:4877/node> | ONNX 推理 / 运行时无需 Python |

---

## 功能亮点

- **声音克隆**：上传 3–10 秒参考音频，克隆音色并合成中/英文文本。
- **风格控制**：英文支持 `default / whispering / shouting / excited / cheerful / terrified / angry / sad / friendly`；中文使用 `default`（与官方 Gradio Demo 一致）。
- **本地优先**：服务默认只监听 `127.0.0.1`，音频与元数据都存放在 `data/`；不上传任何数据。
- **用户体验**：拖拽上传、内置示例音色、自动语言检测、语速/相似度滑杆、交互式音频播放器、下载、历史记录、明暗主题、响应式布局、快捷键 `Ctrl+Enter`。
- **稳定可控**：单worker任务队列避免模型并发争抢 GPU/CPU；结构化错误码；超时与优雅关闭；健康检查接口。
- **零运行时依赖**：Node 侧只用内置模块；Python 侧只需要 torch / librosa / soundfile 等推理必需包（不需要 Gradio、Whisper 或 Web 框架）。

---

## 环境与部署

### 1. 安装 Node.js LTS

项目要求 **Node.js 22+，推荐 Node 24 LTS**（当前 Active LTS）。仓库已附带 `.nvmrc` 与 `.node-version`：

```bash
nvm install 24 && nvm use 24
node -v     # v24.x.x
```

Windows 用户可直接从 [nodejs.org](https://nodejs.org/) 下载 LTS 安装包。

> `npm run setup` 会自动检查 Node 版本：主版本号为偶数且 ≥22（22/24/26…）才标记为 LTS；若检测到奇数版本（例如 v25），会打印"非 LTS 版本"警告并建议使用 `nvm use 24`。实测 v25 可正常运行，但生产部署请使用 LTS。

### 随项目携带精简 Node LTS 运行时（可选）

目标机器不想单独安装 Node 时，可把官方 Node LTS 运行时精简后放进项目根目录的 `node/`：

```powershell
# Windows（仅保留 node.exe，约 90 MB）
npm run bundle:node
# 需要连 npm 一起打包时：
powershell -ExecutionPolicy Bypass -File scripts\bundle-node.ps1 -WithNpm
```

```bash
# macOS / Linux
npm run bundle:node:unix
# 需要带 npm：bash scripts/bundle-node.sh --with-npm
```

脚本读取 `.nvmrc` 查询 v24 最新 LTS 补丁版本，下载官方包，只保留运行必需文件并校验版本。`scripts/start.ps1` 与 `scripts/start.sh` 会**自动优先使用** `node/` 中的运行时；`npm run setup` 也会显示自带运行时状态。当前项目已打包 Node **v24.22.3 Krypton LTS**（89.7 MB，仅运行时）。

### 2. 准备 Python 推理环境

推荐 Python 3.10 / 3.11。可复用已有的 OpenVoice Conda/venv 环境，也可新建：

```bash
# Windows
py -3.10 -m venv .venv
.venv\Scripts\pip install -r engine/requirements.txt
# 若需要 GPU，请按机器 CUDA 版本安装对应 torch，例如：
.venv\Scripts\pip install torch --index-url https://download.pytorch.org/whl/cu121

# macOS / Linux
python3 -m venv .venv
.venv/bin/pip install -r engine/requirements.txt
```

> 如果你已经装过 OpenVoice（例如 ComfyUI Manager 的 `envs/openvoice`），`npm run setup` 会自动探测并复用它，无需重复安装。

### 3. 准备模型权重（V1）

从官方下载 [checkpoints_1226.zip](https://myshell-public-repo-host.s3.amazonaws.com/openvoice/checkpoints_1226.zip)，解压到项目根目录的 `Model/`，最终目录结构如下：

```text
Model/
├── base_speakers/
│   ├── EN/
│   │   ├── config.json
│   │   ├── checkpoint.pth
│   │   ├── en_default_se.pth
│   │   └── en_style_se.pth
│   └── ZH/
│       ├── config.json
│       ├── checkpoint.pth
│       └── zh_default_se.pth
└── converter/
    ├── config.json
    └── checkpoint.pth
```

> 项目也支持直接指向已有的权重目录。只要设置 `.env` 中的 `OPENVOICE_CHECKPOINTS_DIR` 即可，不必复制 430 MB 文件。当前项目已自带完整的 `Model/`（9 个文件，431.3 MB）。

**启动时的模型检查**：`start.bat` / `scripts/start.ps1` / `start.sh` 会先运行 `scripts/model-check.mjs`，检查 9 个必需文件是否齐全、大小是否正常，并与 `Model/manifest.json` 对比判断模型是否发生变化（提示是否需要重新下载/更新）。若文件缺失或不完整，启动会中止并给出官方下载链接。也可手动执行：`node scripts/model-check.mjs`。

### 4. 一键启动

```bash
npm install
npm run setup       # 探测 Node / Python / 权重，生成 .env
npm run build
npm start
```

打开 <http://127.0.0.1:4877>。

Windows 也可直接运行：

```powershell
.\scripts\start.ps1
```

macOS / Linux：

```bash
chmod +x scripts/start.sh
./scripts/start.sh
```

开发模式（热重载）：`npm run dev`。

---

## 配置

所有配置集中在 `.env`（可从 `.env.example` 复制）。`npm run setup` 会按本机环境自动填充关键项。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `ENGINE` | `python` | `python` = PyTorch 子进程；`onnx` = 纯 Node 推理，无需 Python |
| `ONNX_MODEL_DIR` | `./ModelONNX` | ONNX 模型目录 |
| `ONNX_MODEL_DOWNLOAD` | `prompt` | `yes` 缺失时自动下载 / `no` 跳过 / `prompt` 启动时询问 |
| `PORT` | `4877` | Web 服务端口 |
| `HOST` | `127.0.0.1` | 监听地址；改为 `0.0.0.0` 可局域网访问（请注意安全） |
| `DATA_DIR` | `./data` | 上传音频、生成结果、日志的根目录 |
| `PYTHON_BIN` | `python` | 含 torch 的 Python 解释器；可填 `.venv/Scripts/python.exe` |
| `OPENVOICE_SOURCE_DIR` | `./engine/OpenVoice` | 随项目附带的 OpenVoice Python 源码 |
| `OPENVOICE_CHECKPOINTS_DIR` | `./Model` | 模型权重目录 |
| `SAMPLES_DIR` | `./engine/samples` | 内置示例参考音频 |
| `DEVICE` | `auto` | `auto` / `cuda` / `cpu` |
| `BASE_SPEAKER_PROVIDER` | `builtin` | 默认基础说话人：`builtin` / `openai` / `melotts` |
| `OPENAI_API_KEY` | 空 | OpenAI 兼容 TTS 的密钥；配置后自动解锁 `openai` 基础说话人 |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | 兼容接口地址（支持自建服务） |
| `OPENAI_TTS_MODEL` | `tts-1` | TTS 模型名 |
| `OPENAI_TTS_VOICE` | `nova` | 默认音色，可在请求中覆盖 |
| `MELOTTS_SPEAKER` | 空 | MeloTTS 说话人；为空则用第一个可用说话人 |
| `MODEL_VERSION` | `v1` | `v1` 使用 `Model/`，`v2` 使用 `ModelV2/` |
| `OPENVOICE_V2_DIR` | `./ModelV2` | V2 权重目录（converter + ses） |
| `SYNTHESIS_TIMEOUT_MS` | `300000` | 单次合成超时 |
| `MAX_TEXT_LENGTH` | `500` | 文本长度上限 |
| `MAX_UPLOAD_BYTES` | `20971520` | 参考音频上传上限（20 MB） |
| `WATERMARK` | `false` | 是否写入 MyShell 水印（需 `wavmark` 包） |
| `WATERMARK_MESSAGE` | `@OpenVoiceNode` | 水印内容 |
| `USE_VAD` | `false` | 开启需 whisper-timestamped + pydub；适合噪声较大的参考音频 |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

---

## REST API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 引擎状态、能力（设备/风格/采样率）、运行时间 |
| `GET` | `/api/voices` | 音色列表（内置示例 + 已上传） |
| `POST` | `/api/voices` | 上传参考音频；原始音频字节，`X-Voice-Name` 请求头指定名称 |
| `DELETE` | `/api/voices/:id` | 删除上传的音色 |
| `POST` | `/api/synthesize` | 提交合成任务，返回 `jobId` |
| `GET` | `/api/jobs/:id` | 查询任务状态与结果 |
| `GET` | `/api/jobs` | 最近 100 个任务 |
| `GET` | `/api/audio/:id` | 流式播放音频 |
| `POST` | `/api/watermark/detect` | 上传音频字节，检测水印；返回 `{"result":{"detected":true,"message":"..."}}` |

`synthesize` 请求体：

```json
{
  "text": "你好，欢迎使用 OpenVoice。",
  "voiceId": "sample_demo_speaker2",
  "language": "auto",
  "style": "default",
  "speed": 1.0,
  "tau": 0.3,
  "baseProvider": "builtin",
  "voice": ""
}
```

`language` 可选 `auto` / `zh` / `en` / `es` / `fr` / `ja` / `ko` / `de` / `ru` / `it` / `pt`；`builtin` 只支持中英文，其他语言需选择 `openai` 或 `melotts`。中文 + `builtin` 会自动忽略 `style`。可用基础说话人由 `/api/health` 的 `engine.capabilities.baseProviders` 动态返回。

---

## 跨语言、V2 与水印检测

**可替换基础说话人**：OpenVoice 只克隆音色，语言/口音/情绪由基础说话人 TTS 决定。本项目提供三种基础说话人：

| provider | 语言 | 前提 |
| --- | --- | --- |
| `builtin` | 中 / 英 | 随项目自带 `Model/`（V1），支持 9 种英文风格 |
| `openai` | 任意语言 | 在 `.env` 配置 `OPENAI_API_KEY`；兼容任何实现 `/v1/audio/speech` 的服务 |
| `melotts` | 英/西/法/中/日/韩 | 在 Python 环境执行 `pip install melotts` 与 `python -m unidic download` |

Web 界面「高级设置 → 基础说话人」可逐任务切换；未配置的 provider 不会出现在下拉框中。

**V2 模型**：官方 GitHub 的 V2 权重链接已失效，本项目从官方 HuggingFace 仓库下载：

```bash
npm run bundle:model:v2     # 下载到 ModelV2/（125 MB）
```

然后在 `.env` 设置 `MODEL_VERSION=v2` 并使用 `melotts` 或 `openai` 基础说话人（V2 没有内置 EN/ZH VITS 基础说话人）。启动脚本会按版本检查对应权重目录。

**水印检测**：`POST /api/watermark/detect` 直接上传音频字节；界面上在生成结果区点击「检测水印」。检测要求启用 `wavmark`（该包在官方环境中已包含），且解码内容需与 `WATERMARK_MESSAGE` 相符才判定为检测到。

---

## 纯 Node 模式（ONNX，无需 Python）

如果你希望部署时**完全不安装 Python**，切换到 ONNX 模式：

```bash
# 1. 修改 .env
ENGINE=onnx
OPENAI_API_KEY=<你的密钥>            # 或自建兼容服务
OPENAI_BASE_URL=https://api.openai.com/v1
ONNX_MODEL_DOWNLOAD=prompt           # 启动时询问是否下载模型

# 2. 正常启动（脚本会自动检查模型并询问是否下载）
start.bat
```

启动时脚本会先检查 `ModelONNX/`；模型缺失时会询问「是否现在下载 ONNX 模型（约 153 MB）？[Y/n]」。也可手动控制：

```bash
node scripts/onnx-model.mjs --check       # 只检查
node scripts/onnx-model.mjs --download    # 直接下载
npm run model:onnx                        # 同上（检查）
```

ONNX 模型来自社区的 [Hinotsuba/OpenVoice-ONNX-v2](https://huggingface.co/Hinotsuba/OpenVoice-ONNX-v2)（V2 音色提取器 + 转换器）。该模式的数据流：

```text
OpenAI 兼容 TTS（Node HTTP 调用）→ 基础语音 WAV
→ Node 内计算线性频谱（自实现 FFT）
→ tone_extract.onnx 提取源/目标音色
→ tone_color.onnx 转换 → WAV 输出
```

**ONNX 模式的限制**：
- 基础语音必须来自 OpenAI 兼容 TTS 接口（需密钥或本地服务），没有内置的 EN/ZH VITS 与 9 种英文风格；
- 音色转换器是社区 V2 ONNX 版本，音质与官方 V1/V2 可能有差异；
- 不支持水印检测（该能力仅在 Python 模式提供）；
- 非 WAV 参考音频需要本机安装 `ffmpeg`（用于解码 mp3/flac/ogg）。
- `onnxruntime-node` 是本模式唯一的第三方运行时依赖（已加入 `package.json`）。

切换回默认模式：把 `.env` 的 `ENGINE` 改回 `python` 即可，原有 V1/V2 模型与全部能力保持不变。

---

## 项目结构

```text
OPENVoice/
├── engine/
│   ├── OpenVoice/          # 随项目附带的官方 Python 源码（含一处 enable_watermark 修复）
│   ├── openvoice_engine.py # JSON-lines 推理子进程
│   ├── requirements.txt    # 精简后的推理依赖
│   └── samples/            # 内置参考音频
├── src/onnx/               # 纯 Node 推理：FFT/频谱、WAV、ONNX 会话
├── src/                    # Node.js 24 / TypeScript 后端
│   ├── index.ts            # 启动与优雅关闭
│   ├── server.ts           # HTTP 路由 + 静态资源
│   ├── engine-client.ts    # 子进程管理与协议
│   ├── job-manager.ts      # 单 worker 任务队列
│   ├── voice-library.ts    # 音色与产物存储
│   └── ...
├── Model/                  # OpenVoice V1 权重（9 个文件，431 MB）
├── ModelV2/                # OpenVoice V2 权重（converter + ses，125 MB）
├── ModelONNX/              # 纯 Node 模式用的 ONNX 模型（约 153 MB，可启动时下载）
├── web/                    # 无构建步骤的原生前端（HTML / CSS / ES Modules）
├── scripts/                # 跨平台 setup / start 脚本
├── test/                   # node:test 单元测试
└── data/                   # 运行时数据（已 gitignore）
```

详细架构说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，问题排查见 [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)。

---

## 与原 Gradio Demo 的差异

| 项目 | 原版 | 本项目 |
| --- | --- | --- |
| 入口 | `python openvoice_app.py` + Gradio | `npm start`（Node.js LTS） |
| 交互 | Gradio 组件 | 自研 Web 工作台，拖拽上传/播放器/历史/主题 |
| 语言检测 | `langid` | 内置轻量 CJK 检测，无额外依赖 |
| 基础说话人 | 固定 EN/ZH | `builtin` / OpenAI 兼容 TTS / MeloTTS 三种，可逐任务切换，支持跨语言 |
| 参考音频处理 | `se_extractor.get_se`（依赖 Whisper/pydub） | 默认直接 `extract_se`；可在 `.env` 开启 `USE_VAD` |
| 水印 | 默认开启，无检测 UI | 默认关闭，按需开启；提供水印检测 API 与界面按钮 |
| 模型版本 | 仅 V1 demo | V1 + V2（从官方 HuggingFace 仓库下载） |
| 并发 | Gradio queue | Node 侧单 worker 队列 + 任务状态 API |

---

## 质量门禁

每次打包/部署前请在本地依次运行：

```bash
npm run typecheck
npm test
npm run build
```

任一步失败都不要部署。

---

## 致谢与许可

- 模型与原始实现：[MyShell OpenVoice](https://github.com/myshell-ai/OpenVoice)，MIT License（V1/V2 均允许商用）。
- 本项目新增的 Node.js / Web 代码遵循 MIT License。
- 生成音频请遵守当地法律法规与参考音频的授权要求。
