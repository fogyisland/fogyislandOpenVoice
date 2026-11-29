import type { EngineCapabilities, InferenceEngine } from './types.js';

export type EngineName = 'python' | 'onnx';

/** Routes each job to the engine selected by the requesting page. */
export class EngineRouter implements InferenceEngine {
  constructor(
    private readonly engines: Record<EngineName, InferenceEngine>,
    private readonly defaultEngine: EngineName,
  ) {}

  public get capabilities(): EngineCapabilities | null {
    return this.engines[this.defaultEngine].capabilities;
  }

  public get isReady(): boolean {
    return this.engines[this.defaultEngine].isReady;
  }

  public async start(): Promise<EngineCapabilities> {
    return this.engines[this.defaultEngine].start();
  }

  public async stop(): Promise<void> {
    await Promise.all([
      this.engines.python.stop(),
      this.engines.onnx.stop(),
    ]);
  }

  public async request<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<T> {
    const requested = params.engine === 'python' || params.engine === 'onnx'
      ? params.engine as EngineName
      : this.defaultEngine;
    const engine = this.engines[requested];
    const forwarded: Record<string, unknown> = { ...params };
    delete forwarded.engine;
    return engine.request<T>(method, forwarded, timeoutMs);
  }

  /** Status of both engines for the health endpoint. */
  public describe(): Record<string, unknown> {
    const describeOne = (engine: InferenceEngine): Record<string, unknown> => ({
      ready: engine.isReady,
      capabilities: engine.capabilities,
      error: engine.lastError ?? null,
    });
    return {
      python: describeOne(this.engines.python),
      onnx: describeOne(this.engines.onnx),
    };
  }
}
