import { CoachLaneKind, selectCoachLaneRoute } from '../shared/llmRouting';
import { AppSettings, EffortLevel, LlmProviderType, LlmTokenUsage } from '../shared/types';
import {
  agyStreamPool,
  AgyStreamPreResponseError,
  isStreamPoolSupported,
  StreamPoolSessionMode,
} from './agyStreamPool';
import { claudeCliManager, resolveClaudePath } from './claudeCliProvider';
import { codexCliManager, resolveCodexPath } from './codexCliProvider';
import {
  ensureSandboxDir,
  formatAuthFriendlyError,
  resolveAgyPath,
  runAgyOneShot,
  runHttpApi,
} from './llmProviders';

export { formatAuthFriendlyError };

export interface GatewayRunRequest {
  laneKey: string;
  laneKind: CoachLaneKind;
  sessionMode: StreamPoolSessionMode;
  prompt: string;
  fallbackFullPrompt?: string;
  timeoutMs: number;
  maxTurns?: number;
  idleTtlMs?: number;
  signal?: AbortSignal;
  modelOverride?: string;
  effortOverride?: EffortLevel;
}

export interface GatewayRunResult {
  text: string;
  model: string;
  provider: LlmProviderType;
  usage?: LlmTokenUsage;
}

const MODEL_ENCODES_EFFORT_REGEX = /-(low|medium|high|xhigh|max)$/i;

export async function runCoachGatewayTurn(
  req: GatewayRunRequest,
  settings: AppSettings,
): Promise<GatewayRunResult> {
  const route = selectCoachLaneRoute(req.laneKind, settings);
  const model = req.modelOverride !== undefined ? req.modelOverride : route.model;
  const effort = req.effortOverride !== undefined ? req.effortOverride : route.effort;
  const timeoutMs = req.timeoutMs > 0 ? req.timeoutMs : route.timeoutMs;

  try {
    if (route.provider === 'agy-cli') {
      const agyPath = resolveAgyPath(settings);
      if (!agyPath) {
        throw new Error('未检测到 agy CLI，请在设置中一键安装并登录 Antigravity CLI');
      }
      const runAgyAttempt = async (
        attemptModel: string,
        attemptTimeoutMs: number,
        attemptPrompt: string,
      ): Promise<GatewayRunResult> => {
        const cleanAttemptModel = attemptModel.trim();
        const attemptEffort: EffortLevel | '' =
          cleanAttemptModel && MODEL_ENCODES_EFFORT_REGEX.test(cleanAttemptModel)
            ? ''
            : (effort ?? '');

        if (isStreamPoolSupported(agyPath)) {
          try {
            const res = await agyStreamPool.runTurn({
              agyPath,
              sandboxDir: ensureSandboxDir(),
              model: cleanAttemptModel,
              effort: attemptEffort,
              laneKey: req.laneKey,
              sessionMode: req.sessionMode,
              maxTurns: req.maxTurns,
              idleTtlMs: req.idleTtlMs,
              prompt: attemptPrompt,
              timeoutMs: attemptTimeoutMs,
              signal: req.signal,
            });
            return {
              text: res.text,
              model: cleanAttemptModel || 'agy-default',
              provider: 'agy-cli',
              usage: res.usage,
            };
          } catch (err) {
            if (req.signal?.aborted || !(err instanceof AgyStreamPreResponseError)) {
              throw err;
            }
            // Stream pool failed before any response; fall back to one-shot invocation.
          }
        }

        const fallbackRes = await runAgyOneShot(
          agyPath,
          attemptPrompt,
          cleanAttemptModel,
          attemptEffort,
          attemptTimeoutMs,
          req.signal,
        );
        return {
          text: fallbackRes.text,
          model: fallbackRes.model,
          provider: 'agy-cli',
        };
      };

      const cleanModel = model.trim();
      const fallbackModel =
        req.modelOverride === undefined ? (route.fallbackModel?.trim() ?? '') : '';

      try {
        return await runAgyAttempt(cleanModel, timeoutMs, req.prompt);
      } catch (err) {
        const orig = err instanceof Error ? err.message : String(err);
        const isAuthFailure = formatAuthFriendlyError(err, 'agy-cli') !== orig;
        if (
          req.signal?.aborted ||
          isAuthFailure ||
          !fallbackModel ||
          fallbackModel === cleanModel
        ) {
          throw err;
        }
        const fallbackTimeoutMs =
          req.laneKind === 'postgame' ? Math.min(timeoutMs, 75_000) : timeoutMs;
        return await runAgyAttempt(
          fallbackModel,
          fallbackTimeoutMs,
          req.fallbackFullPrompt ?? req.prompt,
        );
      }
    }

    if (route.provider === 'claude-cli') {
      const claudePath = resolveClaudePath(settings);
      if (!claudePath) {
        throw new Error('未检测到 claude CLI，请在设置中一键安装并完成 Claude 订阅登录');
      }
      const res = await claudeCliManager.runTurn({
        claudePath,
        laneKey: req.laneKey,
        sessionMode: req.sessionMode,
        model,
        effort,
        fallbackModel: route.fallbackModel,
        prompt: req.prompt,
        fallbackFullPrompt: req.fallbackFullPrompt,
        timeoutMs,
        maxTurns: req.maxTurns,
        signal: req.signal,
      });
      return {
        text: res.text,
        model: res.model,
        provider: 'claude-cli',
        usage: res.usage,
      };
    }

    if (route.provider === 'codex-cli') {
      const codexPath = resolveCodexPath(settings);
      if (!codexPath) {
        throw new Error('未检测到 codex CLI，请在设置中一键安装并完成 ChatGPT 订阅登录');
      }
      const res = await codexCliManager.runTurn({
        codexPath,
        laneKey: req.laneKey,
        sessionMode: req.sessionMode,
        model,
        effort,
        prompt: req.prompt,
        fallbackFullPrompt: req.fallbackFullPrompt,
        timeoutMs,
        maxTurns: req.maxTurns,
        signal: req.signal,
      });
      return {
        text: res.text,
        model: res.model,
        provider: 'codex-cli',
        usage: res.usage,
      };
    }

    const httpSettings =
      req.modelOverride !== undefined
        ? { ...settings, httpModel: req.modelOverride }
        : settings;
    const httpRes = await runHttpApi(req.prompt, httpSettings, timeoutMs, req.signal);
    return {
      text: httpRes.text,
      model: httpRes.model,
      provider: 'http-api',
    };
  } catch (err) {
    if (req.signal?.aborted) {
      throw err instanceof Error ? err : new Error('LLM 请求已取消');
    }
    const friendly = formatAuthFriendlyError(err, route.provider);
    const orig = err instanceof Error ? err.message : String(err);
    throw friendly !== orig ? new Error(friendly) : err;
  }
}

export function prewarmCoachGateway(
  laneKind: CoachLaneKind,
  laneKey: string,
  settings: AppSettings,
): void {
  const route = selectCoachLaneRoute(laneKind, settings);
  if (route.provider !== 'agy-cli') return;
  const agyPath = resolveAgyPath(settings);
  if (!agyPath || !isStreamPoolSupported(agyPath)) return;
  const model = route.model.trim();
  const effort: EffortLevel | '' =
    model && MODEL_ENCODES_EFFORT_REGEX.test(model) ? '' : (route.effort ?? '');
  agyStreamPool.prewarm({
    agyPath,
    sandboxDir: ensureSandboxDir(),
    model,
    effort,
    laneKey,
    sessionMode: laneKind === 'match-coach' ? 'stateful' : 'stateless',
    maxTurns: laneKind === 'match-coach' ? 18 : undefined,
    idleTtlMs: laneKind === 'match-coach' ? 900_000 : undefined,
  });
}

export function retireCoachGatewayLane(laneKey: string): void {
  agyStreamPool.retireLane(laneKey);
  claudeCliManager.retireLane(laneKey);
  codexCliManager.retireLane(laneKey);
}

export function getCoachGatewayLaneTurnCount(laneKey: string): number {
  return Math.max(
    agyStreamPool.getLaneTurnCount(laneKey),
    claudeCliManager.getLaneTurnCount(laneKey),
    codexCliManager.getLaneTurnCount(laneKey),
  );
}

export function isCoachGatewayLaneBusy(laneKey: string): boolean {
  return (
    agyStreamPool.isLaneBusy(laneKey) ||
    claudeCliManager.isLaneBusy(laneKey) ||
    codexCliManager.isLaneBusy(laneKey)
  );
}

export function disposeCoachGateway(): void {
  agyStreamPool.disposeAll();
  claudeCliManager.disposeAll();
  codexCliManager.disposeAll();
}
