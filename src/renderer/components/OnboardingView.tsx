import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, ExternalLink, Loader2, RefreshCw, Wifi } from 'lucide-react';
import type { AppSettings, CliAuthState, CliStatus } from '../../shared/types';

export type SubscriptionCliProvider = 'agy-cli' | 'codex-cli' | 'claude-cli';

interface OnboardingViewProps {
  settings: AppSettings;
  cliStatus: CliStatus;
  isManual?: boolean;
  onSaveSettings: (partial: Partial<AppSettings>) => Promise<void>;
  onRefreshCliStatus: () => Promise<CliStatus | null>;
  onComplete: (provider: SubscriptionCliProvider) => Promise<void>;
  onUseApiKey: () => Promise<void>;
  onSkipToSimulator: () => Promise<void>;
  onDismissManual?: () => void;
}

interface SubscriptionOption {
  id: SubscriptionCliProvider;
  title: string;
  sub: string;
  installCmd: string;
  loginCmd: string;
}

const SUBSCRIPTION_OPTIONS: SubscriptionOption[] = [
  {
    id: 'agy-cli',
    title: 'Google Gemini 订阅',
    sub: 'Antigravity · Pro / Ultra',
    installCmd: 'irm https://antigravity.google/cli/install.ps1 | iex',
    loginCmd: 'agy login',
  },
  {
    id: 'codex-cli',
    title: 'ChatGPT 订阅',
    sub: 'Codex · Plus / Pro',
    installCmd: 'irm https://chatgpt.com/codex/install.ps1 | iex',
    loginCmd: 'codex login',
  },
  {
    id: 'claude-cli',
    title: 'Claude 订阅',
    sub: 'Claude Code · Pro / Max',
    installCmd: 'irm https://claude.ai/install.ps1 | iex',
    loginCmd: 'claude auth login',
  },
];

function getCliMeta(
  cliStatus: CliStatus,
  provider: SubscriptionCliProvider,
): { installed: boolean; path: string; auth?: CliAuthState } {
  if (provider === 'agy-cli') {
    return { installed: cliStatus.agyInstalled, path: cliStatus.agyPath, auth: cliStatus.agyAuth };
  }
  if (provider === 'codex-cli') {
    return { installed: cliStatus.codexInstalled, path: cliStatus.codexPath, auth: cliStatus.codexAuth };
  }
  return { installed: cliStatus.claudeInstalled, path: cliStatus.claudePath, auth: cliStatus.claudeAuth };
}

function getStatusBadge(
  installed: boolean,
  auth?: CliAuthState,
): { text: string; tone: 'ok' | 'warn' | 'check' | 'miss' } {
  if (!installed) return { text: '未安装', tone: 'miss' };
  if (auth === 'authenticated') return { text: '已就绪', tone: 'ok' };
  if (auth === 'unauthenticated') return { text: '需登录', tone: 'warn' };
  return { text: '待验证', tone: 'check' };
}

function pickInitialProvider(settings: AppSettings, cliStatus: CliStatus): SubscriptionCliProvider {
  for (const opt of SUBSCRIPTION_OPTIONS) {
    const meta = getCliMeta(cliStatus, opt.id);
    if (meta.installed && meta.auth === 'authenticated') return opt.id;
  }
  for (const opt of SUBSCRIPTION_OPTIONS) {
    if (getCliMeta(cliStatus, opt.id).installed) return opt.id;
  }
  if (settings.provider === 'agy-cli' || settings.provider === 'codex-cli' || settings.provider === 'claude-cli') {
    return settings.provider;
  }
  return 'agy-cli';
}

function InlineCopyCmd({ label, cmd }: { label: string; cmd: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable; command remains selectable.
    }
  };

  return (
    <div className="cmd">
      <span className="cmd-label">{label}</span>
      <div className="cmd-box">
        <span className="cmd-prompt">&gt;</span>
        <code className="cmd-code" title={cmd}>
          {cmd}
        </code>
        <button type="button" className="btn btn--quiet btn--sm" onClick={handleCopy}>
          {copied ? <Check size={10} /> : <Copy size={10} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
    </div>
  );
}

export const OnboardingView: React.FC<OnboardingViewProps> = ({
  settings,
  cliStatus,
  isManual = false,
  onSaveSettings,
  onRefreshCliStatus,
  onComplete,
  onUseApiKey,
  onSkipToSimulator,
  onDismissManual,
}) => {
  const [selected, setSelected] = useState<SubscriptionCliProvider>(() =>
    pickInitialProvider(settings, cliStatus),
  );
  const [showManualCmd, setShowManualCmd] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [allowBypassTest, setAllowBypassTest] = useState(false);
  const didAutoRefreshRef = useRef(false);

  useEffect(() => {
    if (!window.advisorApi || didAutoRefreshRef.current) return;
    const anyInstalled =
      cliStatus.agyInstalled || cliStatus.codexInstalled || cliStatus.claudeInstalled;
    const needsAuthCheck =
      !anyInstalled ||
      (cliStatus.agyInstalled && (!cliStatus.agyAuth || cliStatus.agyAuth === 'unknown')) ||
      (cliStatus.codexInstalled && (!cliStatus.codexAuth || cliStatus.codexAuth === 'unknown')) ||
      (cliStatus.claudeInstalled && (!cliStatus.claudeAuth || cliStatus.claudeAuth === 'unknown'));
    if (!needsAuthCheck) return;
    didAutoRefreshRef.current = true;
    void onRefreshCliStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isManual || !onDismissManual) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismissManual();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isManual, onDismissManual]);

  const activeOpt = SUBSCRIPTION_OPTIONS.find((o) => o.id === selected) ?? SUBSCRIPTION_OPTIONS[0];
  const meta = getCliMeta(cliStatus, selected);
  const isReady = meta.installed && meta.auth === 'authenticated';

  const handleSelect = (id: SubscriptionCliProvider) => {
    setSelected(id);
    setFeedback(null);
    setAllowBypassTest(false);
  };

  const handleLaunchSetup = async (action: 'install' | 'login') => {
    if (!window.advisorApi) {
      setFeedback({ ok: false, text: '浏览器预览模式下请展开下方手动命令执行' });
      setShowManualCmd(true);
      return;
    }
    setLaunching(true);
    setFeedback(null);
    try {
      const res = await window.advisorApi.launchCliSetup(selected, action);
      setFeedback({
        ok: res.ok,
        text:
          res.message ||
          (action === 'install'
            ? '已打开安装终端，完成后点击「重新检测」'
            : '已打开登录终端，完成浏览器授权后点击「测试并开始」'),
      });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : '启动终端失败' });
    } finally {
      setLaunching(false);
    }
  };

  const handleRefresh = async () => {
    setDetecting(true);
    setFeedback(null);
    try {
      const next = await onRefreshCliStatus();
      if (next) {
        const nextMeta = getCliMeta(next, selected);
        if (nextMeta.installed && nextMeta.auth === 'authenticated') {
          setFeedback({ ok: true, text: `${activeOpt.title} 已就绪，可点击「测试连接并开始」` });
        } else if (nextMeta.installed && nextMeta.auth === 'unauthenticated') {
          setFeedback({ ok: true, text: '已检测到 CLI，请完成浏览器登录' });
        } else if (nextMeta.installed) {
          setFeedback({ ok: true, text: '已检测到 CLI，可点击「测试并开始」验证连接' });
        } else {
          setFeedback({ ok: false, text: '仍未检测到 CLI，安装完成后请重试' });
        }
      }
    } finally {
      setDetecting(false);
    }
  };

  const handleTestAndStart = async () => {
    if (!window.advisorApi) {
      await onComplete(selected);
      return;
    }
    setTesting(true);
    setFeedback(null);
    try {
      await onSaveSettings({ provider: selected });
      const res = await window.advisorApi.testLlm();
      if (res.ok) {
        await onComplete(selected);
      } else {
        setAllowBypassTest(true);
        setFeedback({
          ok: false,
          text: `${res.message || '连接失败'}（请确认已完成浏览器登录）`,
        });
      }
    } catch (err) {
      setAllowBypassTest(true);
      setFeedback({ ok: false, text: err instanceof Error ? err.message : '测试异常' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="ob co-phase" aria-label="首次订阅配置">
      <div className="ob-head">
        <div className="ob-head-row">
          <h1 className="ob-title">LoL Draft &amp; Coach</h1>
          {isManual && onDismissManual && (
            <button type="button" className="link" onClick={onDismissManual}>
              返回
            </button>
          )}
        </div>
        <p className="ob-sub">连接你已有的 AI 订阅，无需 API Key</p>
      </div>

      <div className="ob-cards" role="radiogroup" aria-label="选择 AI 订阅">
        {SUBSCRIPTION_OPTIONS.map((opt) => {
          const st = getCliMeta(cliStatus, opt.id);
          const badge = getStatusBadge(st.installed, st.auth);
          const active = opt.id === selected;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`ob-card ${active ? 'is-active' : ''}`}
              onClick={() => handleSelect(opt.id)}
            >
              <span className="ob-card-main">
                <span className="ob-card-title">{opt.title}</span>
                <span className="ob-card-sub">{opt.sub}</span>
              </span>
              <span className={`ob-state is-${badge.tone}`}>
                <span className="ob-state-dot" />
                {badge.text}
              </span>
            </button>
          );
        })}
      </div>

      <div className="ob-actions">
        {!meta.installed ? (
          <>
            <button
              type="button"
              className="btn btn--primary ob-act-primary"
              onClick={() => void handleLaunchSetup('install')}
              disabled={launching}
            >
              {launching ? <Loader2 size={12} className="spin" /> : <ExternalLink size={12} />}
              一键安装并登录
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleRefresh()}
              disabled={detecting}
            >
              <RefreshCw size={11} className={detecting ? 'spin' : ''} />
              重新检测
            </button>
          </>
        ) : !isReady ? (
          meta.auth === 'unauthenticated' ? (
            <>
              <button
                type="button"
                className="btn btn--primary ob-act-primary"
                onClick={() => void handleLaunchSetup('login')}
                disabled={launching}
              >
                {launching ? <Loader2 size={12} className="spin" /> : <ExternalLink size={12} />}
                浏览器登录
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void handleTestAndStart()}
                disabled={testing}
              >
                {testing ? <Loader2 size={11} className="spin" /> : <Wifi size={11} />}
                测试并开始
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn--primary ob-act-primary"
                onClick={() => void handleTestAndStart()}
                disabled={testing}
              >
                {testing ? <Loader2 size={12} className="spin" /> : <Wifi size={12} />}
                {testing ? '验证连接中…' : '测试并开始'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void handleLaunchSetup('login')}
                disabled={launching}
              >
                {launching ? <Loader2 size={11} className="spin" /> : <ExternalLink size={11} />}
                浏览器登录
              </button>
            </>
          )
        ) : (
          <>
            <button
              type="button"
              className="btn btn--primary ob-act-primary"
              onClick={() => void handleTestAndStart()}
              disabled={testing}
            >
              {testing ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
              {testing ? '连接测试中…' : '测试连接并开始'}
            </button>
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => void handleRefresh()}
              disabled={detecting}
              title="重新检测本地 CLI 状态"
            >
              <RefreshCw size={11} className={detecting ? 'spin' : ''} />
            </button>
          </>
        )}
      </div>

      {feedback && (
        <div className={`result ${feedback.ok ? 'result--ok' : 'result--err'}`}>
          <span className="result-dot" />
          <span>{feedback.text}</span>
        </div>
      )}

      {allowBypassTest && (
        <div className="ob-bypass">
          <button type="button" className="link link--brass" onClick={() => void onComplete(selected)}>
            先保存此订阅并进入 →
          </button>
        </div>
      )}

      <div className="ob-manual">
        <button
          type="button"
          className="link ob-manual-toggle"
          onClick={() => setShowManualCmd((v) => !v)}
          aria-expanded={showManualCmd}
        >
          <span>手动命令</span>
          {showManualCmd ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
        </button>
        {showManualCmd && (
          <div className="ob-manual-body">
            <InlineCopyCmd label="安装 (PowerShell)" cmd={activeOpt.installCmd} />
            <InlineCopyCmd label="登录" cmd={activeOpt.loginCmd} />
          </div>
        )}
      </div>

      <div className="ob-foot">
        <button type="button" className="link" onClick={() => void onUseApiKey()}>
          已有 API Key →
        </button>
        <span className="standby-sep" aria-hidden />
        <button type="button" className="link link--brass" onClick={() => void onSkipToSimulator()}>
          先逛模拟演练 →
        </button>
      </div>
    </section>
  );
};

export default OnboardingView;
