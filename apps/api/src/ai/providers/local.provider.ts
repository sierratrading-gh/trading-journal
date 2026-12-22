import { Injectable, Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpus, freemem, totalmem } from 'node:os';
import {
  DEFAULT_LOCAL_AI_URL,
  DOCKER_LOCAL_AI_URL,
  type LocalHardwareTier,
  type LocalLlmCheckDto,
} from '@trading-journal/shared';
import { AppConfigService } from '../../config/app-config.service';
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiModelOption,
  AiProvider,
  AiProviderStreamEvent,
} from './ai-provider.interface';
import { DEFAULT_MAX_TOKENS } from './ai-provider.interface';
import {
  collectCompletion,
  streamChatCompletions,
  type ChatCompletionsModel,
} from './openai-compat';

const execFileAsync = promisify(execFile);

export const LOCAL_DEFAULT = 'qwen3:8b';

/** Curated local models recommended for Ollama / LM Studio / vLLM, ordered by tier. */
const LOCAL_MODELS: ChatCompletionsModel[] = [
  { id: 'qwen3:8b', label: 'Qwen3 8B (8–16 GB RAM · strong tools)', vision: false, price: [0, 0] },
  { id: 'gemma3:12b', label: 'Gemma 3 12B (12–16 GB RAM · vision)', vision: true, price: [0, 0] },
  { id: 'llama3.2-vision:11b', label: 'Llama 3.2 Vision 11B (12–16 GB RAM · vision)', vision: true, price: [0, 0] },
  { id: 'qwen3:30b-a3b', label: 'Qwen3 30B-A3B MoE (24–32 GB RAM · fast + tools)', vision: false, price: [0, 0] },
  { id: 'mistral-small3.1:24b', label: 'Mistral Small 3.1 24B (24–32 GB RAM · vision + tools)', vision: true, price: [0, 0] },
  { id: 'gemma3:27b', label: 'Gemma 3 27B (24–32 GB RAM · vision)', vision: true, price: [0, 0] },
  { id: 'qwen3:32b', label: 'Qwen3 32B (32–48 GB RAM · deep reasoning)', vision: false, price: [0, 0] },
  { id: 'llama3.3:70b', label: 'Llama 3.3 70B (48–64+ GB RAM · peak local)', vision: false, price: [0, 0] },
];

export function normalizeLocalBaseUrl(raw: string): string {
  const cleaned = (raw || DEFAULT_LOCAL_AI_URL).trim().replace(/\/+$/, '');
  return cleaned || DEFAULT_LOCAL_AI_URL;
}

export function isRunningInDocker(): boolean {
  return existsSync('/.dockerenv');
}

export function classifyHardwareTier(totalRamGb: number, gpuVramGb: number | null): LocalHardwareTier {
  const effective = Math.max(totalRamGb, gpuVramGb ?? 0);
  if (effective < 8) return 'insufficient';
  if (effective < 16) return 'lightweight';
  if (effective < 32) return 'midrange';
  return 'high';
}

async function detectNvidiaGpu(): Promise<{ name: string; vramGb: number } | null> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 2500 },
    );
    const first = stdout.trim().split(/\r?\n/)[0];
    if (!first) return null;
    const [nameRaw, memMbRaw] = first.split(',');
    const name = (nameRaw ?? '').trim();
    const memMb = Number.parseFloat((memMbRaw ?? '').trim());
    if (!name || !Number.isFinite(memMb)) return null;
    return { name, vramGb: Math.round((memMb / 1024) * 10) / 10 };
  } catch {
    return null;
  }
}

/**
 * Local / Ollama OpenAI-compatible implementation of {@link AiProvider}.
 * Connects to a user-hosted Ollama, LM Studio, llama.cpp, or vLLM server over
 * `/v1/chat/completions` — never bundles or auto-downloads model weights inside Docker.
 */
@Injectable()
export class LocalOpenAiProvider implements AiProvider {
  readonly name = 'local';
  private readonly logger = new Logger(LocalOpenAiProvider.name);

  constructor(private readonly config: AppConfigService) {}

  isConfigured(): boolean {
    return this.config.localAiBaseUrl.trim().length > 0;
  }

  builtInDefaultModel(): string {
    return LOCAL_DEFAULT;
  }

  defaultModel(): string {
    const custom = this.config.aiModel.trim();
    return custom || LOCAL_DEFAULT;
  }

  availableModels(): AiModelOption[] {
    const def = this.defaultModel();
    const list: ChatCompletionsModel[] = LOCAL_MODELS.some((m) => m.id === def)
      ? LOCAL_MODELS
      : [{ id: def, label: def, vision: this.config.localAiVision, price: [0, 0] }, ...LOCAL_MODELS];
    return list.map(({ id, label, vision }) => ({ id, label, vision }));
  }

  streamText(req: AiCompletionRequest): AsyncIterable<AiProviderStreamEvent> {
    const model = req.model ?? this.defaultModel();
    const entry = LOCAL_MODELS.find((m) => m.id === model);
    const baseUrl = normalizeLocalBaseUrl(this.config.localAiBaseUrl);
    const url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
    const vision = this.config.localAiVision || Boolean(entry?.vision);

    return streamChatCompletions(
      {
        label: 'Local LLM',
        url,
        apiKey: this.config.localAiApiKey,
        model,
        vision,
        price: [0, 0],
        buildBody: (messages, tools) => ({
          model,
          max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
          stream: true,
          messages,
          ...(tools ? { tools } : {}),
        }),
        logger: this.logger,
      },
      req,
    );
  }

  complete(req: AiCompletionRequest): Promise<AiCompletionResult> {
    return collectCompletion(this.streamText(req), req.model ?? this.defaultModel());
  }

  /**
   * Preflight check for local LLM readiness: inspects RAM, CPU, optional GPU, Docker
   * host-networking gotchas, and probes `{baseUrl}/models` to verify reachability and
   * discover already-installed models.
   */
  async checkEnvironment(baseUrlOverride?: string): Promise<LocalLlmCheckDto> {
    const inDocker = isRunningInDocker();
    const recommendedBaseUrl = inDocker ? DOCKER_LOCAL_AI_URL : DEFAULT_LOCAL_AI_URL;
    const baseUrl = normalizeLocalBaseUrl(baseUrlOverride || this.config.localAiBaseUrl || recommendedBaseUrl);
    const probeUrl = `${baseUrl}/models`;

    const totalRamGb = Math.round((totalmem() / 1024 ** 3) * 10) / 10;
    const freeRamGb = Math.round((freemem() / 1024 ** 3) * 10) / 10;
    const cpuCores = cpus().length;
    const gpu = await detectNvidiaGpu();
    const hardwareTier = classifyHardwareTier(totalRamGb, gpu?.vramGb ?? null);

    const warnings: string[] = [];
    if (hardwareTier === 'insufficient') {
      warnings.push(
        `Detected ${totalRamGb} GB RAM. Running a local 7B–8B model requires at least 8 GB RAM (16 GB+ recommended); performance may be unstable or fail to load.`,
      );
    }
    if (inDocker && /:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(baseUrl)) {
      warnings.push(
        `Running inside Docker: "localhost" / "127.0.0.1" refers to the app container itself. Use ${DOCKER_LOCAL_AI_URL} to reach Ollama or LM Studio on your host machine.`,
      );
    }
    if (inDocker && !gpu) {
      warnings.push(
        'Docker container does not see an NVIDIA GPU directly — this is normal when Ollama / LM Studio runs on your host OS (your host handles GPU acceleration).',
      );
    }

    let reachable = false;
    let probeError: string | null = null;
    const discoveredModels: string[] = [];

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      const apiKey = this.config.localAiApiKey.trim();
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const res = await fetch(probeUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) {
        probeError = `Server responded with HTTP ${res.status}`;
      } else {
        const json = (await res.json()) as { data?: Array<{ id?: string }>; models?: Array<{ name?: string; id?: string }> };
        const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
        for (const item of rawList) {
          const id = (item?.id ?? (item as { name?: string })?.name ?? '').trim();
          if (id && !discoveredModels.includes(id)) discoveredModels.push(id);
        }
        reachable = true;
      }
    } catch (err) {
      probeError =
        err instanceof Error
          ? `Could not reach ${probeUrl} (${err.message}). Make sure Ollama or LM Studio is running.`
          : `Could not reach ${probeUrl}.`;
    }

    return {
      inDocker,
      recommendedBaseUrl,
      totalRamGb,
      freeRamGb,
      cpuCores,
      gpuName: gpu?.name ?? null,
      gpuVramGb: gpu?.vramGb ?? null,
      hardwareTier,
      warnings,
      reachable,
      probeUrl,
      probeError,
      discoveredModels,
    };
  }
}
