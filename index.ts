import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk/core";
import type {
  ImageGenerationProvider,
  ImageGenerationRequest,
  ImageGenerationResult,
  GeneratedImageAsset,
} from "openclaw/plugin-sdk/image-generation-core";
import type {
  VideoGenerationProvider,
  VideoGenerationRequest,
  VideoGenerationResult,
  GeneratedVideoAsset,
} from "openclaw/plugin-sdk/video-generation-core";

function resolveLitellmBaseUrl(cfg: any): string {
  return cfg?.models?.providers?.["webai"]?.baseUrl || "http://localhost:4000";
}

function buildLitellmProvider(): ImageGenerationProvider {
  return {
    id: "webai",
    label: "WebAI",
    defaultModel: "gpt-image-2",
    models: ["gpt-image-2", "doubao-image"],
    capabilities: {
      generate: {
        maxCount: 4,
        supportsSize: true,
        supportsAspectRatio: false,
        supportsResolution: false,
      },
      edit: {
        enabled: false,
        maxCount: 0,
        maxInputImages: 0,
        supportsSize: false,
        supportsAspectRatio: false,
        supportsResolution: false,
      },
    },
    isConfigured: (ctx) => {
      const providerCfg = ctx.cfg?.models?.providers?.["webai"];
      return !!(providerCfg?.apiKey);
    },
    generateImage: async (req: ImageGenerationRequest): Promise<ImageGenerationResult> => {
      const providerCfg = req.cfg?.models?.providers?.["webai"];
      if (!providerCfg?.apiKey) {
        throw new Error("WebAI API key missing");
      }

      const baseUrl = resolveLitellmBaseUrl(req.cfg);
      const apiKey = providerCfg.apiKey;
      const rawModel = req.model || "gpt-image-2";
      const model = rawModel.includes("/") ? rawModel.substring(rawModel.indexOf("/") + 1) : rawModel;
      const count = Math.min(req.count || 1, 4);

      const response = await fetch(`${baseUrl}/images/generations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          prompt: req.prompt,
          n: count,
          size: req.size || "1024x1024",
        }),
        signal: req.timeoutMs ? AbortSignal.timeout(req.timeoutMs) : undefined,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(
          `LiteLLM API error ${response.status}: ${text.slice(0, 500)}`,
        );
      }

      const payload = await response.json() as Record<string, unknown>;
      const data = payload.data as Array<{ url?: string; b64_json?: string }> | undefined;

      if (!data?.length) {
        throw new Error("LiteLLM response missing image data");
      }

      const images: GeneratedImageAsset[] = [];

      for (let i = 0; i < data.length; i++) {
        const entry = data[i];
        let buffer: Buffer;
        let mimeType = "image/png";

        if (entry.b64_json) {
          buffer = Buffer.from(entry.b64_json, "base64");
        } else if (entry.url) {
          const imgResponse = await fetch(entry.url, {
            signal: req.timeoutMs ? AbortSignal.timeout(req.timeoutMs) : undefined,
          });
          if (!imgResponse.ok) {
            throw new Error(`Failed to download image ${i + 1}: ${imgResponse.status}`);
          }
          const arrayBuffer = await imgResponse.arrayBuffer();
          buffer = Buffer.from(arrayBuffer);
          const contentType = imgResponse.headers.get("content-type") || "image/png";
          mimeType = contentType.split(";")[0].trim() || "image/png";
        } else {
          throw new Error(`LiteLLM response entry ${i + 1} missing both url and b64_json`);
        }

        images.push({
          buffer,
          mimeType,
          fileName: `litellm-${i + 1}.png`,
        });
      }

      return {
        images,
        model,
        metadata: { provider: "litellm" },
      };
    },
  };
}

const POLL_INTERVAL_MS = 5000;
const MAX_POLL_ATTEMPTS = 120;

interface VideoCreateResponse {
  task_id?: string;
  status?: string;
  error?: { message?: string; type?: string; param?: string; code?: string };
}

interface VideoPollResponse {
  task_id?: string;
  status?: string;
  url?: string;
  format?: string;
  metadata?: {
    duration?: number;
    fps?: number;
    width?: number;
    height?: number;
    seed?: number;
  };
  error?: { message?: string; code?: number };
}

function buildVideoProvider(): VideoGenerationProvider {
  return {
    id: "webai",
    label: "WebAI Video",
    defaultModel: "webai/doubao-video",
    models: ["webai/doubao-video", "webai/doubao-video-1080p"],
    defaultTimeoutMs: 300000,
    capabilities: {
      generate: {
        maxVideos: 1,
        maxDurationSeconds: 60,
        supportsSize: true,
        supportsAspectRatio: false,
        supportsResolution: false,
        supportsAudio: false,
        supportsWatermark: false,
      },
      imageToVideo: {
        enabled: true,
        maxVideos: 1,
        maxInputImages: 1,
        maxDurationSeconds: 60,
        supportsSize: false,
        supportsAspectRatio: false,
        supportsResolution: false,
        supportsAudio: false,
        supportsWatermark: false,
      },
    },
    isConfigured: (ctx) => {
      const providerCfg = ctx.cfg?.models?.providers?.["webai"];
      return !!(providerCfg?.apiKey);
    },
    generateVideo: async (req: VideoGenerationRequest): Promise<VideoGenerationResult> => {
      const providerCfg = req.cfg?.models?.providers?.["webai"];
      if (!providerCfg?.apiKey) {
        throw new Error("WebAI Video API key missing");
      }

      const baseUrl = resolveLitellmBaseUrl(req.cfg);
      const apiKey = providerCfg.apiKey;
      const rawModel = req.model || "webai/doubao-video";
      const model = rawModel.includes("/") ? rawModel.substring(rawModel.indexOf("/") + 1) : rawModel;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      };

      const body: Record<string, unknown> = {
        model,
        prompt: req.prompt,
      };

      if (req.size) {
        const m = req.size.match(/(\d+)x(\d+)/i);
        if (m) {
          body.width = parseInt(m[1], 10);
          body.height = parseInt(m[2], 10);
        }
      }
      if (req.aspectRatio) {
        if (req.aspectRatio.includes("16:9")) { body.width = 1152; body.height = 648; }
        else if (req.aspectRatio.includes("9:16")) { body.width = 648; body.height = 1152; }
        else if (req.aspectRatio.includes("1:1")) { body.width = 768; body.height = 768; }
        else if (req.aspectRatio.includes("4:3")) { body.width = 1024; body.height = 768; }
        else if (req.aspectRatio.includes("3:4")) { body.width = 768; body.height = 1024; }
      }

      body.duration = 5;
      body.fps = 24;
      body.n = 1;

      if (req.inputImages?.length) {
        const firstImage = req.inputImages[0];
        if (firstImage.url) {
          body.image = firstImage.url;
        } else if (firstImage.buffer) {
          body.image = `data:${firstImage.mimeType || "image/png"};base64,${firstImage.buffer.toString("base64")}`;
        }
      }

      if (req.providerOptions) {
        Object.assign(body, req.providerOptions);
      }

      const timeoutMs = req.timeoutMs || 300000;

      const createResponse = await fetch(`${baseUrl}/video/generations`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });

      if (!createResponse.ok) {
        const text = await createResponse.text().catch(() => "");
        throw new Error(`WebAI Video create task error ${createResponse.status}: ${text.slice(0, 500)}`);
      }

      const createPayload = await createResponse.json() as VideoCreateResponse;

      if (createPayload.error) {
        throw new Error(`WebAI Video create task failed: ${createPayload.error.message || "unknown error"}`);
      }

      const taskId = createPayload.task_id;

      if (!taskId) {
        throw new Error(`WebAI Video create task response missing task_id: ${JSON.stringify(createPayload).slice(0, 500)}`);
      }

      const startTime = Date.now();
      let lastStatus = "";

      for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
        if (Date.now() - startTime > timeoutMs) {
          throw new Error(`WebAI Video generation timed out after ${Math.round(timeoutMs / 1000)}s (last status: ${lastStatus})`);
        }

        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

        let pollPayload: VideoPollResponse;
        try {
          const pollResponse = await fetch(`${baseUrl}/video/generations/${taskId}`, {
            headers,
            signal: AbortSignal.timeout(10000),
          });

          if (!pollResponse.ok) {
            continue;
          }

          pollPayload = await pollResponse.json() as VideoPollResponse;
        } catch {
          continue;
        }

        if (pollPayload!.error) {
          throw new Error(`WebAI Video generation failed: ${pollPayload!.error!.message || "task failed"}`);
        }

        const status = pollPayload!.status || "";
        lastStatus = status;

        if (status === "completed") {
          const videoUrl = pollPayload!.url;
          if (!videoUrl) {
            throw new Error(`WebAI Video task completed but url is missing: ${JSON.stringify(pollPayload).slice(0, 500)}`);
          }

          const videos: GeneratedVideoAsset[] = [{
            url: videoUrl,
            mimeType: pollPayload!.format === "mp4" ? "video/mp4" : `video/${pollPayload!.format || "mp4"}`,
            fileName: `webai-video-${taskId}.${pollPayload!.format || "mp4"}`,
          }];

          return {
            videos,
            model,
            metadata: { provider: "webai", taskId, ...pollPayload!.metadata },
          };
        }

        if (status === "failed") {
          const errorMsg = pollPayload!.error?.message || "unknown error";
          throw new Error(`WebAI Video generation failed: ${errorMsg}`);
        }

        // queued / in_progress → 继续轮询
      }

      throw new Error(`WebAI Video polling exhausted after ${MAX_POLL_ATTEMPTS} attempts (last status: ${lastStatus})`);
    },
  };
}

function buildVideoStatusTool(api: OpenClawPluginApi) {
  return {
    name: "webai_video_status",
    label: "WebAI Video Status",
    description: "Check status and get result of a WebAI video generation task by task_id",
    parameters: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "The task_id returned by video generation" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
    execute: async (_toolCallId: string, params: Record<string, unknown>) => {
      const { task_id } = params as { task_id: string };
      const providerCfg = api.config?.models?.providers?.["webai"];

      if (!providerCfg?.apiKey) {
        return { content: [{ type: "text" as const, text: "Error: webai provider not configured or missing apiKey" }] };
      }

      const baseUrl = resolveLitellmBaseUrl(api);
      const pollUrl = `${baseUrl}/video/generations/${task_id}`;

      const resp = await fetch(pollUrl, {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${providerCfg.apiKey}`,
        },
        signal: AbortSignal.timeout(15000),
      });

      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        return { content: [{ type: "text" as const, text: `HTTP ${resp.status}: ${text.slice(0, 500)}` }] };
      }

      const data = await resp.json() as VideoPollResponse;

      const lines: string[] = [
        `task_id: ${data.task_id || "unknown"}`,
        `status: ${data.status || "unknown"}`,
      ];
      if (data.url) lines.push(`url: ${data.url}`);
      if (data.format) lines.push(`format: ${data.format}`);
      if (data.metadata) {
        if (data.metadata.duration) lines.push(`duration: ${data.metadata.duration}s`);
        if (data.metadata.fps) lines.push(`fps: ${data.metadata.fps}`);
        if (data.metadata.width && data.metadata.height) lines.push(`size: ${data.metadata.width}x${data.metadata.height}`);
      }
      if (data.error) lines.push(`error: ${data.error.message || JSON.stringify(data.error)}`);

      return { content: [{ type: "text" as const, text: lines.join("\n") }] };
    },
  };
}

export default {
  id: "webai",
  name: "WebAI Image",
  description: "WebAI image generation (supports URL responses)",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    api.registerImageGenerationProvider(buildLitellmProvider());
    api.registerVideoGenerationProvider(buildVideoProvider());
    api.registerTool(buildVideoStatusTool(api) as any);
  },
};
