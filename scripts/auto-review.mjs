import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_DIFF_CHARS = 14000;
const MAX_UNTRACKED_CHARS = 4000;
const SANDBOX_DIR = path.join(os.tmpdir(), 'lol-bot-advisor-review-empty');
const VALID_VERDICTS = new Set(['APPROVE', 'CHANGES_REQUESTED', 'BLOCK']);
const VALID_SEVERITIES = new Set(['block', 'warn', 'nit']);
const CMD_UNSAFE_CHARS_RE = /["%&|<>^!\r\n\0]/;

function stripAnsi(text) {
  return String(text || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function normPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function getFilePriority(filePath) {
  const p = normPath(filePath);
  if (p.startsWith('src/')) return 1;
  if (p.startsWith('scripts/')) return 2;
  if (p === 'package.json') return 3;
  if (p.startsWith('tests/')) return 4;
  return 5;
}

export function selectDiffBudget(fileDiffs, maxChars = MAX_DIFF_CHARS) {
  const sorted = [...(fileDiffs || [])].sort((a, b) => {
    const pa = getFilePriority(a.file);
    const pb = getFilePriority(b.file);
    if (pa !== pb) return pa - pb;
    return normPath(a.file).localeCompare(normPath(b.file));
  });

  let remaining = Math.max(500, maxChars);
  const included = [];
  const omitted = [];

  for (const item of sorted) {
    const diffText = String(item.diff || '');
    if (!diffText.trim()) continue;
    if (diffText.length <= remaining) {
      included.push({ file: normPath(item.file), diff: diffText, truncated: false });
      remaining -= diffText.length;
    } else if (remaining >= 400) {
      const slice = diffText.slice(0, remaining - 40) + '\n... (truncated for review budget)\n';
      included.push({ file: normPath(item.file), diff: slice, truncated: true });
      remaining = 0;
    } else {
      omitted.push(normPath(item.file));
    }
  }

  return { included, omitted };
}

export function buildReviewPrompt({ included = [], omitted = [], baseRef = 'HEAD' }) {
  const diffSections = included
    .map((x) => `### FILE: ${x.file}${x.truncated ? ' (truncated)' : ''}\n${x.diff}`)
    .join('\n\n');
  const omittedNote =
    omitted.length > 0 ? `\n注意：因长度预算略过了以下低优先级文件：${omitted.join(', ')}\n` : '';

  return [
    '你是资深且严格的 LoL Draft Advisor 独立只读代码审查官（Code Reviewer）。',
    '【严格禁令】不要调用任何工具、不要读取文件、不要执行命令、不要联网。只基于下方 Diff 输出唯一一个合法的 JSON 对象，严禁输出 Markdown 代码块或任何额外解释文字。',
    '【审查重点（按优先级）】',
    '1. Playbook vs Code（极其重要）：如果 Diff 把“个人英雄偏好、打法风格、禁用某个英雄、逆风/顺风个人习惯”硬编码进 src/ 代码（这些本应写入 %APPDATA%\\lol-bot-advisor\\user_playbook.md 或 settings.json），必须判定 verdict="BLOCK" 且 shouldUsePlaybookInstead=true！',
    '2. 防改乱与专注度：是否混入了无关改动、大段复制粘贴、明显臃肿的临时补丁、削弱测试或绕过安全检查。',
    '3. 正确性与可靠性：空值/边界条件、未清理的 watcher/timer、Windows 路径/BOM/PowerShell 5.1 陷阱、Electron sandbox:true 规则（src/main/preload.ts 严禁相对运行时 import/require）。',
    '4. Riot Vanguard 安全红线：严禁对 LCU/2999 发起写请求，严禁进程内存读取/注入/模拟键鼠。',
    '【输出 JSON Schema】严格返回唯一 JSON：',
    '{"verdict":"APPROVE|CHANGES_REQUESTED|BLOCK","score":1-10,"summaryZh":"<=40字通俗中文总评","shouldUsePlaybookInstead":false,"findings":[{"severity":"block|warn|nit","file":"相对路径","titleZh":"简短问题标题","reasonZh":"给零基础用户看的通俗原因","fixHintZh":"给编码助手看的具体修复指令"}]}',
    `【对比基准】${baseRef}`,
    omittedNote,
    '【待审查 Diff】',
    diffSections,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function tryExtractBalancedJsonObjects(text) {
  const results = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('{', i);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = start; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end !== -1) {
      results.push(text.slice(start, end + 1));
      i = end + 1;
    } else {
      i = start + 1;
    }
  }
  return results;
}

export function parseReviewJson(rawText) {
  const cleaned = stripAnsi(rawText).trim();
  if (!cleaned) {
    throw new Error('AI 审查返回为空');
  }

  const attempts = [cleaned];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(cleaned)) !== null) {
    if (m[1]?.trim()) attempts.push(m[1].trim());
  }
  for (const objStr of tryExtractBalancedJsonObjects(cleaned)) {
    attempts.push(objStr);
  }

  let parsedObj = null;
  for (const candidate of attempts) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        if ('verdict' in obj || 'summaryZh' in obj || 'findings' in obj) {
          parsedObj = obj;
          break;
        }
      }
    } catch {
      // Keep trying
    }
  }

  if (!parsedObj) {
    throw new Error(`无法解析 AI 审查返回的 JSON：${cleaned.slice(0, 180)}`);
  }

  const rawVerdict = String(parsedObj.verdict || '').toUpperCase().trim();
  const shouldUsePlaybookInstead = Boolean(parsedObj.shouldUsePlaybookInstead);
  let verdict = VALID_VERDICTS.has(rawVerdict) ? rawVerdict : 'CHANGES_REQUESTED';

  const rawFindings = Array.isArray(parsedObj.findings) ? parsedObj.findings : [];
  const findings = rawFindings
    .filter((f) => f && typeof f === 'object')
    .map((f) => {
      const sev = String(f.severity || 'warn').toLowerCase().trim();
      return {
        severity: VALID_SEVERITIES.has(sev) ? sev : 'warn',
        file: String(f.file || '(diff)').slice(0, 200),
        titleZh: String(f.titleZh || '需要检查').slice(0, 80),
        reasonZh: String(f.reasonZh || '').slice(0, 240),
        fixHintZh: String(f.fixHintZh || '').slice(0, 260),
      };
    });

  if (shouldUsePlaybookInstead || findings.some((f) => f.severity === 'block')) {
    verdict = 'BLOCK';
  }

  const scoreNum = Number(parsedObj.score);
  const score = Number.isFinite(scoreNum)
    ? Math.max(1, Math.min(10, Math.round(scoreNum)))
    : verdict === 'APPROVE'
      ? 8
      : verdict === 'CHANGES_REQUESTED'
        ? 5
        : 3;

  const summaryZh = String(parsedObj.summaryZh || '').trim().slice(0, 100) ||
    (verdict === 'APPROVE' ? '改动清晰安全，可以通过。' : '发现需要修改的问题，请先修复。');

  return {
    verdict,
    score,
    summaryZh,
    shouldUsePlaybookInstead,
    findings,
  };
}

export function formatAiReviewMarkdown(report) {
  const verdict = String(report.verdict || 'UNKNOWN');
  const icon =
    verdict === 'APPROVE'
      ? '✅ APPROVE（通过）'
      : verdict === 'SKIPPED'
        ? '⏭️ SKIPPED（未配置审查后端，已跳过）'
        : verdict === 'BLOCK'
          ? '🛑 BLOCK（已拦截）'
          : '⚠️ CHANGES_REQUESTED（需修改）';

  const lines = [
    `### 独立 AI 自动代码审查：${icon}`,
    '',
    `- 审查引擎：\`${report.provider || 'auto'}\` ｜ 基准：\`${report.baseRef || 'HEAD'}\``,
  ];
  if (typeof report.score === 'number') {
    lines.push(`- 评分：${report.score}/10`);
  }
  lines.push(`- 总评：${report.summaryZh || '无'}`);
  if (report.shouldUsePlaybookInstead) {
    lines.push(
      '- **提示**：这项需求更适合写入个人教练笔记 `user_playbook.md` 或 `settings.json`，**不需要改源码**！',
    );
  }
  if (Array.isArray(report.findings) && report.findings.length > 0) {
    lines.push('', '#### 审查意见');
    for (const f of report.findings) {
      const fIcon = f.severity === 'block' ? '❌' : f.severity === 'warn' ? '⚠️' : '💡';
      lines.push(`- ${fIcon} \`${f.file}\` **${f.titleZh}**：${f.reasonZh}`);
      if (f.fixHintZh) {
        lines.push(`  - 修复指令：${f.fixHintZh}`);
      }
    }
  }
  return lines.join('\n') + '\n';
}

function fileExists(filePath) {
  try {
    return Boolean(filePath) && fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(baseName) {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${baseName}${ext}`);
      if (fileExists(candidate)) return candidate;
    }
  }
  return '';
}

function loadAdvisorSettings() {
  const appData = process.env.APPDATA || '';
  if (!appData) return {};
  const settingsPath = path.join(appData, 'lol-bot-advisor', 'settings.json');
  try {
    if (!fs.existsSync(settingsPath)) return {};
    const raw = fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function resolveCliExecutable(kind, settings) {
  const home = process.env.USERPROFILE || os.homedir();
  const localAppData = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';

  const custom =
    kind === 'codex-cli'
      ? settings.codexPath
      : kind === 'claude-cli'
        ? settings.claudePath
        : settings.agyPath;
  if (typeof custom === 'string' && fileExists(custom.trim())) return custom.trim();

  const known =
    kind === 'codex-cli'
      ? [
          localAppData && path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
          path.join(home, '.local', 'bin', 'codex.exe'),
          appData && path.join(appData, 'npm', 'codex.cmd'),
          appData && path.join(appData, 'npm', 'codex.exe'),
        ]
      : kind === 'claude-cli'
        ? [
            path.join(home, '.local', 'bin', 'claude.exe'),
            localAppData && path.join(localAppData, 'Programs', 'claude', 'claude.exe'),
            localAppData && path.join(localAppData, 'Programs', 'claude-code', 'claude.exe'),
            localAppData && path.join(localAppData, 'claude', 'claude.exe'),
            appData && path.join(appData, 'npm', 'claude.cmd'),
            appData && path.join(appData, 'npm', 'claude.exe'),
          ]
        : [
            localAppData && path.join(localAppData, 'agy', 'bin', 'agy.exe'),
            localAppData && path.join(localAppData, 'agy', 'bin', 'agy.cmd'),
            path.join(home, '.local', 'bin', 'agy.exe'),
            path.join(home, '.local', 'bin', 'agy.cmd'),
          ];

  for (const c of known) {
    if (c && fileExists(c)) return c;
  }

  const binName = kind === 'codex-cli' ? 'codex' : kind === 'claude-cli' ? 'claude' : 'agy';
  return findInPath(binName);
}

function buildSpawnInvocation(exePath, args) {
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
  if (!isWinCmd) {
    return { cmd: exePath, args, windowsVerbatimArguments: false };
  }
  if (CMD_UNSAFE_CHARS_RE.test(exePath)) {
    throw new Error(`CLI 路径含不安全字符: ${exePath}`);
  }
  const parts = [`"${exePath}"`];
  for (const v of args) {
    if (v === '') {
      parts.push('""');
      continue;
    }
    if (CMD_UNSAFE_CHARS_RE.test(v)) {
      throw new Error('CLI 参数含不安全字符，已拒绝执行');
    }
    parts.push(/\s/.test(v) ? `"${v}"` : v);
  }
  return {
    cmd: process.env.COMSPEC || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${parts.join(' ')}"`],
    windowsVerbatimArguments: true,
  };
}

function runSubprocess({ exePath, args, stdinText, timeoutMs, cwd }) {
  return new Promise((resolve, reject) => {
    const inv = buildSpawnInvocation(exePath, args);
    const child = spawn(inv.cmd, inv.args, {
      cwd,
      windowsHide: true,
      windowsVerbatimArguments: inv.windowsVerbatimArguments,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        } else {
          child.kill('SIGKILL');
        }
      } catch {}
      reject(new Error(`AI 审查超时（>${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(`CLI 退出码 ${code}: ${stripAnsi(stderr).trim().slice(0, 240)}`));
        return;
      }
      resolve({ stdout, stderr, code });
    });

    if (typeof stdinText === 'string') {
      child.stdin.write(stdinText, 'utf8');
    }
    child.stdin.end();
  });
}

function parseCodexOutput(raw) {
  let lastText = '';
  for (const line of stripAnsi(raw).split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{') || !t.endsWith('}')) continue;
    try {
      const obj = JSON.parse(t);
      if (obj?.type === 'item.completed' && obj?.item?.type === 'agent_message' && typeof obj.item.text === 'string') {
        lastText = obj.item.text;
      }
    } catch {}
  }
  return lastText || raw;
}

function parseClaudeOutput(raw) {
  const cleaned = stripAnsi(raw).trim();
  try {
    const obj = JSON.parse(cleaned);
    if (obj && typeof obj.result === 'string') return obj.result;
  } catch {}
  return cleaned;
}

async function callBackend({ backend, exePath, model, prompt, timeoutMs }) {
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  const timeoutSec = Math.max(10, Math.min(240, Math.round(timeoutMs / 1000)));

  if (backend === 'codex-cli') {
    const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--json', '-c', 'model_reasoning_effort="medium"'];
    if (model) args.push('-m', model);
    args.push('-');
    const res = await runSubprocess({ exePath, args, stdinText: prompt, timeoutMs, cwd: SANDBOX_DIR });
    return parseCodexOutput(res.stdout);
  }

  if (backend === 'claude-cli') {
    const args = ['-p', '--output-format', 'json', '--tools', '', '--disable-slash-commands'];
    if (model) args.push('--model', model);
    const res = await runSubprocess({ exePath, args, stdinText: prompt, timeoutMs, cwd: SANDBOX_DIR });
    return parseClaudeOutput(res.stdout);
  }

  if (backend === 'agy-cli') {
    const selectedModel = model || 'gemini-4-neon-medium';
    const args = [
      '--disable-slash-commands',
      '--output-format',
      'text',
      '--print-timeout',
      `${timeoutSec}s`,
      '--model',
      selectedModel,
      '-p',
      prompt,
    ];
    const res = await runSubprocess({ exePath, args, timeoutMs, cwd: SANDBOX_DIR });
    return res.stdout;
  }

  if (backend === 'openai-api') {
    const apiKey = process.env.OPENAI_API_KEY || '';
    const apiModel = model || process.env.OPENAI_REVIEW_MODEL || 'gpt-4.1-mini';
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: apiModel,
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
          temperature: 0.1,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) throw new Error(`OpenAI API HTTP ${resp.status}`);
      const data = await resp.json();
      return data?.choices?.[0]?.message?.content || '';
    } finally {
      clearTimeout(t);
    }
  }

  if (backend === 'gemini-api') {
    const apiKey = process.env.GEMINI_API_KEY || '';
    const apiModel = model || 'gemini-2.5-flash';
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(apiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
        }),
        signal: controller.signal,
      });
      if (!resp.ok) throw new Error(`Gemini API HTTP ${resp.status}`);
      const data = await resp.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } finally {
      clearTimeout(t);
    }
  }

  throw new Error(`不支持的审查后端: ${backend}`);
}

function detectBackend(requested, settings) {
  if (requested && requested !== 'auto') {
    if (requested === 'openai-api') {
      return process.env.OPENAI_API_KEY ? { backend: 'openai-api', exePath: '' } : null;
    }
    if (requested === 'gemini-api') {
      return process.env.GEMINI_API_KEY ? { backend: 'gemini-api', exePath: '' } : null;
    }
    const exePath = resolveCliExecutable(requested, settings);
    return exePath ? { backend: requested, exePath } : null;
  }

  const order = [];
  const preferred = settings.provider;
  if (preferred === 'codex-cli' || preferred === 'claude-cli' || preferred === 'agy-cli') {
    order.push(preferred);
  }
  for (const k of ['codex-cli', 'claude-cli', 'agy-cli']) {
    if (!order.includes(k)) order.push(k);
  }

  for (const k of order) {
    const exePath = resolveCliExecutable(k, settings);
    if (exePath) return { backend: k, exePath };
  }

  if (process.env.OPENAI_API_KEY) return { backend: 'openai-api', exePath: '' };
  if (process.env.GEMINI_API_KEY) return { backend: 'gemini-api', exePath: '' };
  return null;
}

function runGit(cwd, args, allowFail = false) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (allowFail) return '';
    throw err;
  }
}

function resolveDefaultBase(cwd) {
  const dirty = runGit(cwd, ['status', '--porcelain'], true).trim();
  if (dirty) return 'HEAD';
  try {
    runGit(cwd, ['rev-parse', '--verify', 'origin/main']);
    return 'origin/main';
  } catch {
    return 'HEAD~1';
  }
}

function splitDiffByFile(diffText) {
  const items = [];
  const lines = String(diffText || '').split(/\r?\n/);
  let currentFile = '';
  let buf = [];
  const flush = () => {
    if (currentFile && buf.length > 0) {
      items.push({ file: currentFile, diff: buf.join('\n') });
    }
    buf = [];
  };
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush();
      const match = line.match(/^diff --git a\/.+ b\/(.+)$/);
      currentFile = match ? normPath(match[1]) : '';
      buf.push(line);
    } else if (currentFile) {
      buf.push(line);
    }
  }
  flush();
  return items;
}

function collectFileDiffs(cwd, baseRef) {
  const rawDiff = runGit(
    cwd,
    ['diff', baseRef, '--', '.', ':(exclude)package-lock.json', ':(exclude)data/patch_latest.json'],
    true,
  );
  const items = splitDiffByFile(rawDiff);

  const statusRaw = runGit(cwd, ['status', '--porcelain'], true);
  for (const line of statusRaw.split(/\r?\n/)) {
    if (!line || !line.startsWith('?? ')) continue;
    const rel = normPath(line.slice(3).trim().replace(/^"|"$/g, ''));
    if (!rel.startsWith('src/') && !rel.startsWith('tests/') && !rel.startsWith('scripts/')) continue;
    const full = path.join(cwd, rel);
    try {
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
      const content = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
      const snippet = content.slice(0, MAX_UNTRACKED_CHARS);
      const addedBlock = snippet
        .split(/\r?\n/)
        .map((l) => `+${l}`)
        .join('\n');
      items.push({
        file: rel,
        diff: `new file: ${rel}\n${addedBlock}${content.length > MAX_UNTRACKED_CHARS ? '\n... (truncated)' : ''}`,
      });
    } catch {}
  }

  return items;
}

function parseArgs(argv) {
  const opts = {
    base: '',
    provider: 'auto',
    model: '',
    timeoutSec: 90,
    ciOptional: false,
    json: false,
    markdown: false,
    output: '',
    saveReport: '.review-last.json',
    noSave: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base' && argv[i + 1]) opts.base = argv[++i];
    else if (a === '--provider' && argv[i + 1]) opts.provider = argv[++i];
    else if (a === '--model' && argv[i + 1]) opts.model = argv[++i];
    else if (a === '--timeout' && argv[i + 1]) opts.timeoutSec = Number(argv[++i]);
    else if (a === '--ci-optional') opts.ciOptional = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--markdown') opts.markdown = true;
    else if (a === '--output' && argv[i + 1]) opts.output = argv[++i];
    else if (a === '--save-report' && argv[i + 1]) opts.saveReport = argv[++i];
    else if (a === '--no-save') opts.noSave = true;
  }
  return opts;
}

function emitAndSave(report, opts, exitCode) {
  if (!opts.noSave && opts.saveReport) {
    try {
      const target = path.resolve(opts.saveReport);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n', 'utf8');
    } catch {}
  }
  const md = formatAiReviewMarkdown(report);
  if (opts.output) {
    fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
    fs.writeFileSync(opts.output, md, 'utf8');
  }
  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(md);
  }
  process.exit(exitCode);
}

async function main() {
  const cwd = process.cwd();
  const opts = parseArgs(process.argv.slice(2));
  const baseRef = opts.base || resolveDefaultBase(cwd);
  const fileDiffs = collectFileDiffs(cwd, baseRef);

  if (fileDiffs.length === 0) {
    emitAndSave(
      {
        reviewedAt: new Date().toISOString(),
        provider: 'none',
        baseRef,
        verdict: 'APPROVE',
        score: 10,
        summaryZh: '无代码改动，无需 AI 审查。',
        shouldUsePlaybookInstead: false,
        findings: [],
      },
      opts,
      0,
    );
    return;
  }

  const settings = loadAdvisorSettings();
  const picked = detectBackend(opts.provider, settings);
  if (!picked) {
    const msg = '未检测到可用的 AI 审查 CLI（codex / claude / agy）或 API Key 环境变量。';
    if (opts.ciOptional) {
      emitAndSave(
        {
          reviewedAt: new Date().toISOString(),
          provider: 'none',
          baseRef,
          verdict: 'SKIPPED',
          summaryZh: msg,
          shouldUsePlaybookInstead: false,
          findings: [],
        },
        opts,
        0,
      );
      return;
    }
    emitAndSave(
      {
        reviewedAt: new Date().toISOString(),
        provider: 'none',
        baseRef,
        verdict: 'BLOCK',
        score: 1,
        summaryZh: msg,
        shouldUsePlaybookInstead: false,
        findings: [
          {
            severity: 'block',
            file: '(env)',
            titleZh: '缺少 AI 审查后端',
            reasonZh: msg,
            fixHintZh: '请先确认 Codex / Claude Code / Antigravity CLI 已登录，或在 CI 中配置 OPENAI_API_KEY / GEMINI_API_KEY。',
          },
        ],
      },
      opts,
      3,
    );
    return;
  }

  const { included, omitted } = selectDiffBudget(fileDiffs, MAX_DIFF_CHARS);
  const prompt = buildReviewPrompt({ included, omitted, baseRef });
  const timeoutMs = Math.max(15, Math.min(240, Number.isFinite(opts.timeoutSec) ? opts.timeoutSec : 90)) * 1000;

  try {
    const rawReply = await callBackend({
      backend: picked.backend,
      exePath: picked.exePath,
      model: opts.model,
      prompt,
      timeoutMs,
    });
    const parsed = parseReviewJson(rawReply);
    const report = {
      reviewedAt: new Date().toISOString(),
      provider: picked.backend,
      baseRef,
      ...parsed,
    };
    const shouldBlock =
      report.verdict === 'BLOCK' ||
      report.verdict === 'CHANGES_REQUESTED' ||
      report.shouldUsePlaybookInstead === true ||
      report.findings.some((f) => f.severity === 'block');
    emitAndSave(report, opts, shouldBlock ? 2 : 0);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emitAndSave(
      {
        reviewedAt: new Date().toISOString(),
        provider: picked.backend,
        baseRef,
        verdict: 'BLOCK',
        score: 1,
        summaryZh: `AI 审查执行失败：${msg.slice(0, 70)}`,
        shouldUsePlaybookInstead: false,
        findings: [
          {
            severity: 'block',
            file: '(auto-review)',
            titleZh: 'AI 审查运行失败',
            reasonZh: msg.slice(0, 220),
            fixHintZh: '请检查 CLI 登录状态和网络，然后重新运行 review:ai。',
          },
        ],
      },
      opts,
      3,
    );
  }
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main();
}
