import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const LCU_FILES = new Set([
  'src/main/lcuWatcher.ts',
  'src/main/liveClientWatcher.ts',
  'src/main/postGameFetcher.ts',
]);

const HIGH_SENSITIVITY_FILES = new Set([
  'src/main/index.ts',
  'src/main/preload.ts',
  'src/main/lcuWatcher.ts',
  'src/main/liveClientWatcher.ts',
  'src/main/settingsStore.ts',
  'src/main/appUpdater.ts',
  'src/main/coachOrchestrator.ts',
]);

const GOVERNANCE_EXACT = new Set([
  'scripts/code-review-gate.mjs',
  'scripts/auto-review.mjs',
]);

const IGNORED_DIFF_COUNT_FILES = new Set([
  'data/patch_latest.json',
  'package-lock.json',
]);

const HTTP_WRITE_METHOD_RE =
  /(?:\bmethod\s*:\s*['"`](POST|PUT|PATCH|DELETE)['"`]|\.(?:post|put|patch|delete)\s*\()/i;
const LCU_MARKER_RE = /(?:lol-|liveclientdata|:2999|lockfile|\blcu\b)/i;
const PROCESS_INJECTION_RE =
  /\b(?:ReadProcessMemory|WriteProcessMemory|OpenProcess|VirtualAllocEx|CreateRemoteThread|SendInput|mouse_event|keybd_event|robotjs|@nut-tree|nut-js|ffi-napi|koffi)\b/;

const SECRET_PATTERNS = [
  { label: 'OpenAI/Anthropic Key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'GitHub Token', re: /\b(?:ghp|gho)_[A-Za-z0-9]{20,}\b/ },
  { label: 'GitHub Fine-Grained PAT', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'Slack Token', re: /\bxox[baprs]-[A-Za-z0-9-]{15,}\b/ },
  { label: 'Private Key Block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const HARDCODED_USER_PATH_RE = /C:[\\/]{1,2}Users[\\/]/i;
const JUNK_EXT_RE = /\.(?:log|bak|tmp|zip|exe|dll|asar)$/i;
const USERDATA_BASENAMES = new Set([
  'settings.json',
  'user_playbook.md',
  'coach_memory.json',
]);

function normPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function isCommentOnlyLine(line) {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

function isCodeFile(filePath) {
  const p = normPath(filePath);
  if (IGNORED_DIFF_COUNT_FILES.has(p)) return false;
  return p.startsWith('src/') || p.startsWith('scripts/') || p === 'package.json';
}

export function checkPreloadSandboxSource(source, file = 'src/main/preload.ts') {
  const findings = [];
  const lines = String(source || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentOnlyLine(line)) continue;
    const isRuntimeRelativeImport =
      /^\s*import\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]\.\.?\//.test(line);
    const isRelativeRequire = /\brequire\s*\(\s*['"]\.\.?\//.test(line);
    if (isRuntimeRelativeImport || isRelativeRequire) {
      findings.push({
        severity: 'block',
        rule: 'preload-sandbox',
        file,
        messageZh: `第 ${i + 1} 行在 sandboxed preload 中引用了相对运行时模块，打包后会导致软件白屏崩溃。`,
        fixHintZh: '在 src/main/preload.ts 中改用纯字符串字面量（允许 import type 类型导入，禁止任何运行时相对 import/require）。',
      });
    }
  }
  return findings;
}

export function checkVanguardSafety(file, addedLines) {
  const norm = normPath(file);
  const findings = [];
  if (norm === 'scripts/code-review-gate.mjs' || norm.startsWith('tests/')) {
    return findings;
  }

  for (const line of addedLines || []) {
    if (isCommentOnlyLine(line)) continue;

    if (norm.startsWith('src/') || norm.startsWith('scripts/')) {
      if (PROCESS_INJECTION_RE.test(line)) {
        findings.push({
          severity: 'block',
          rule: 'vanguard-process-injection',
          file: norm,
          messageZh: '检测到进程内存读写、注入或模拟键鼠 API，违反 Riot Vanguard 只读安全红线。',
          fixHintZh: '移除所有内存读写/注入/模拟输入调用，仅允许读取官方只读本地 HTTP 接口。',
        });
      }
    }

    if (LCU_FILES.has(norm)) {
      if (HTTP_WRITE_METHOD_RE.test(line)) {
        findings.push({
          severity: 'block',
          rule: 'vanguard-lcu-write',
          file: norm,
          messageZh: '检测到 LCU/LiveClient 模块中出现写请求（POST/PUT/PATCH/DELETE），违反只读红线。',
          fixHintZh: 'LCU 与 2999 实时数据接口必须保持 100% GET 只读，立即删除写请求。',
        });
      }
    } else if (norm.startsWith('src/')) {
      if (LCU_MARKER_RE.test(line) && /\b(?:POST|PUT|PATCH|DELETE)\b/.test(line)) {
        findings.push({
          severity: 'block',
          rule: 'vanguard-lcu-write',
          file: norm,
          messageZh: '检测到对 LCU/LiveClient 接口发起写操作（POST/PUT/PATCH/DELETE）的风险。',
          fixHintZh: '禁止向英雄联盟客户端或 LiveClient 发送任何写请求，仅允许只读查询。',
        });
      }
    }
  }
  return findings;
}

export function checkSecretLeaks(file, addedLines) {
  const norm = normPath(file);
  const findings = [];
  if (norm === 'scripts/code-review-gate.mjs' || norm.startsWith('tests/')) {
    return findings;
  }

  for (const line of addedLines || []) {
    for (const pat of SECRET_PATTERNS) {
      if (pat.re.test(line)) {
        findings.push({
          severity: 'block',
          rule: 'secret-or-personal-path',
          file: norm,
          messageZh: `检测到疑似敏感密钥或令牌（${pat.label}），禁止写入仓库。`,
          fixHintZh: '立即移除硬编码密钥，改为读取环境变量或本地用户配置。',
        });
      }
    }
    if (norm.startsWith('src/') && HARDCODED_USER_PATH_RE.test(line)) {
      findings.push({
        severity: 'block',
        rule: 'secret-or-personal-path',
        file: norm,
        messageZh: '检测到硬编码的个人 Windows 用户目录路径（C:\\Users\\...），换电脑会失效且泄露用户名。',
        fixHintZh: '改用 process.env.APPDATA / process.env.LOCALAPPDATA / os.homedir() / app.getPath()。',
      });
    }
  }
  return findings;
}

export function checkDependencyChanges(basePkg, headPkg, allowDeps = false) {
  const findings = [];
  if (!headPkg || typeof headPkg !== 'object') {
    findings.push({
      severity: 'block',
      rule: 'package-identity',
      file: 'package.json',
      messageZh: 'package.json 缺失或不是合法 JSON。',
      fixHintZh: '修复 package.json 的 JSON 格式。',
    });
    return findings;
  }

  if (headPkg.name !== 'lol-bot-advisor') {
    findings.push({
      severity: 'block',
      rule: 'package-identity',
      file: 'package.json',
      messageZh: `package.json 的 name 必须保持为 "lol-bot-advisor"（当前为 "${headPkg.name}"），否则会丢失用户设置与教练笔记路径。`,
      fixHintZh: '将 package.json 的 name 改回 "lol-bot-advisor"。',
    });
  }

  if (!allowDeps && basePkg && typeof basePkg === 'object') {
    const baseDeps = new Set([
      ...Object.keys(basePkg.dependencies || {}),
      ...Object.keys(basePkg.devDependencies || {}),
    ]);
    const headDeps = [
      ...Object.keys(headPkg.dependencies || {}),
      ...Object.keys(headPkg.devDependencies || {}),
    ];
    const added = headDeps.filter((dep) => !baseDeps.has(dep));
    if (added.length > 0) {
      findings.push({
        severity: 'block',
        rule: 'dependency-drift',
        file: 'package.json',
        messageZh: `检测到未经允许新增的第三方依赖：${added.join(', ')}。`,
        fixHintZh: '优先使用现有依赖或 Node 内置模块实现；如确需新增，请联系作者确认后再安装。',
      });
    }
  }
  return findings;
}

function dedupeFindings(findings) {
  const seen = new Set();
  const out = [];
  for (const f of findings) {
    const key = `${f.severity}|${f.rule}|${f.file}|${f.messageZh}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

export function analyzeReviewInput(input) {
  const {
    changedFiles = [],
    addedLinesByFile = {},
    fileContents = {},
    basePkg = null,
    headPkg = null,
    options = {},
  } = input || {};

  const allowGovernance = Boolean(options.allowGovernance);
  const allowDeps = Boolean(options.allowDeps);
  const maxFiles = Number.isFinite(options.maxFiles) ? Number(options.maxFiles) : 12;
  const maxLines = Number.isFinite(options.maxLines) ? Number(options.maxLines) : 900;
  const warnFiles = 6;
  const warnLines = 400;

  const findings = [];
  const normFiles = Array.from(new Set(changedFiles.map(normPath).filter(Boolean)));
  const highSensitivityFiles = normFiles.filter((f) => HIGH_SENSITIVITY_FILES.has(f));

  // 1. Governance tamper check
  if (!allowGovernance) {
    for (const f of normFiles) {
      if (f.startsWith('.github/workflows/') || GOVERNANCE_EXACT.has(f)) {
        findings.push({
          severity: 'block',
          rule: 'governance-tamper',
          file: f,
          messageZh: '禁止擅自修改自动代码审查规则或 CI 工作流文件。',
          fixHintZh: '撤回对 .github/workflows/*、scripts/code-review-gate.mjs、scripts/auto-review.mjs 的修改。',
        });
      }
    }
  }

  // 2. Junk or userData files
  for (const f of normFiles) {
    const base = path.posix.basename(f).toLowerCase();
    if (JUNK_EXT_RE.test(f) || USERDATA_BASENAMES.has(base)) {
      findings.push({
        severity: 'block',
        rule: 'junk-or-userdata-file',
        file: f,
        messageZh: `检测到临时文件、构建产物或个人配置文件（${f}），禁止混入代码仓库。`,
        fixHintZh: '删除或将其加入 .gitignore，不要把日志、安装包或个人设置放进代码目录。',
      });
    }
  }

  // 3. Per-file added-line checks (Vanguard, secrets, bloat, console spam)
  let totalCodeAddedLines = 0;
  const codeFilesChanged = [];
  let addedConsoleLogs = 0;

  for (const f of normFiles) {
    const added = addedLinesByFile[f] || [];
    findings.push(...checkVanguardSafety(f, added));
    findings.push(...checkSecretLeaks(f, added));

    if (isCodeFile(f)) {
      codeFilesChanged.push(f);
      totalCodeAddedLines += added.length;
      if (added.length > 300) {
        findings.push({
          severity: 'warn',
          rule: 'single-file-bloat',
          file: f,
          messageZh: `单个文件新增 ${added.length} 行（>300），改动偏大，容易引入难以维护的大段代码。`,
          fixHintZh: '尽量拆分为小而专注的改动或独立工具函数。',
        });
      }
    }

    if (f.startsWith('src/')) {
      for (const line of added) {
        if (!isCommentOnlyLine(line) && /\bconsole\.log\s*\(/.test(line)) {
          addedConsoleLogs += 1;
        }
      }
    }
  }

  if (addedConsoleLogs > 12) {
    findings.push({
      severity: 'warn',
      rule: 'console-spam',
      file: 'src/',
      messageZh: `本次改动在 src/ 中新增了 ${addedConsoleLogs} 处 console.log（>12）。`,
      fixHintZh: '移除调试用 console.log，或改用主进程 logMain。',
    });
  }

  // 4. Full content checks (preload sandbox, conflict markers, BOM)
  for (const [rawFile, content] of Object.entries(fileContents)) {
    const f = normPath(rawFile);
    if (typeof content !== 'string') continue;

    if (f === 'src/main/preload.ts') {
      findings.push(...checkPreloadSandboxSource(content, f));
    }

    if (options.full && normFiles.length === 0) {
      // Full scan on clean repo: check Vanguard invariants
      if (f.startsWith('src/') || (f.startsWith('scripts/') && f !== 'scripts/code-review-gate.mjs')) {
        findings.push(...checkVanguardSafety(f, content.split(/\r?\n/)));
      }
    } else if (options.full && !normFiles.includes(f)) {
      if (f.startsWith('src/') || (f.startsWith('scripts/') && f !== 'scripts/code-review-gate.mjs')) {
        findings.push(...checkVanguardSafety(f, content.split(/\r?\n/)));
      }
    }

    const shouldCheckHygiene =
      normFiles.includes(f) &&
      (f.startsWith('src/') ||
        f.startsWith('tests/') ||
        (f.startsWith('scripts/') && f.endsWith('.mjs')) ||
        f === 'package.json');

    if (shouldCheckHygiene) {
      if (content.startsWith('\uFEFF')) {
        findings.push({
          severity: 'block',
          rule: 'conflict-or-bom',
          file: f,
          messageZh: '文件开头包含 UTF-8 BOM 隐藏字符，可能破坏解析或构建。',
          fixHintZh: '使用无 BOM 的 UTF-8 编码重新保存该文件。',
        });
      }
      const hasConflict = content
        .split(/\r?\n/)
        .some((line) => /^(?:<{7}|>{7})/.test(line));
      if (hasConflict) {
        findings.push({
          severity: 'block',
          rule: 'conflict-or-bom',
          file: f,
          messageZh: '检测到未解决的 Git 合并冲突标记（<<<<<<< / >>>>>>>）。',
          fixHintZh: '完整解决冲突并删除所有冲突标记后再继续。',
        });
      }
    }
  }

  // 5. package.json identity & dependency drift
  if (headPkg !== null || normFiles.includes('package.json') || options.full) {
    if (headPkg !== null) {
      findings.push(...checkDependencyChanges(basePkg, headPkg, allowDeps));
    }
  }

  // 6. Blast radius checks
  if (codeFilesChanged.length > maxFiles) {
    findings.push({
      severity: 'block',
      rule: 'blast-radius-files',
      file: '(diff)',
      messageZh: `单次改动涉及 ${codeFilesChanged.length} 个代码文件（上限 ${maxFiles}），改动面过大容易把项目改乱。`,
      fixHintZh: '把需求拆成更小、一次只做一件事的改动。',
    });
  } else if (codeFilesChanged.length > warnFiles) {
    findings.push({
      severity: 'warn',
      rule: 'blast-radius-files',
      file: '(diff)',
      messageZh: `单次改动涉及 ${codeFilesChanged.length} 个代码文件（建议 <= ${warnFiles}）。`,
      fixHintZh: '检查是否顺手改了与当前目标无关的文件。',
    });
  }

  if (totalCodeAddedLines > maxLines) {
    findings.push({
      severity: 'block',
      rule: 'blast-radius-lines',
      file: '(diff)',
      messageZh: `单次改动新增 ${totalCodeAddedLines} 行代码（上限 ${maxLines}），体积过大。`,
      fixHintZh: '精简实现或拆分为多个小步骤，每步单独验收。',
    });
  } else if (totalCodeAddedLines > warnLines) {
    findings.push({
      severity: 'warn',
      rule: 'blast-radius-lines',
      file: '(diff)',
      messageZh: `单次改动新增 ${totalCodeAddedLines} 行代码（建议 <= ${warnLines}）。`,
      fixHintZh: '确认新增代码都属于本次目标，避免冗余复制。',
    });
  }

  const deduped = dedupeFindings(findings);
  const blockCount = deduped.filter((f) => f.severity === 'block').length;
  const warnCount = deduped.filter((f) => f.severity === 'warn').length;
  const verdict = blockCount > 0 ? 'BLOCK' : warnCount > 0 ? 'WARN' : 'PASS';

  return {
    verdict,
    blockCount,
    warnCount,
    changedFileCount: normFiles.length,
    codeFileCount: codeFilesChanged.length,
    addedCodeLines: totalCodeAddedLines,
    highSensitivityFiles,
    findings: deduped,
  };
}

export function formatReviewMarkdown(report) {
  const badge =
    report.verdict === 'BLOCK'
      ? '🛑 BLOCK（已拦截）'
      : report.verdict === 'WARN'
        ? '⚠️ WARN（建议检查）'
        : '✅ PASS（通过）';

  const lines = [
    `### 静态安全与防改乱闸门：${badge}`,
    '',
    `- 改动文件数：${report.changedFileCount}（代码文件：${report.codeFileCount}）`,
    `- 新增代码行数：${report.addedCodeLines}`,
    `- 阻断问题（block）：${report.blockCount} ｜ 提醒（warn）：${report.warnCount}`,
  ];

  if (report.highSensitivityFiles && report.highSensitivityFiles.length > 0) {
    lines.push(`- 高敏感核心文件：${report.highSensitivityFiles.map((f) => `\`${f}\``).join('、')}`);
  }

  if (report.findings && report.findings.length > 0) {
    lines.push('', '#### 检查明细');
    for (const f of report.findings) {
      const icon = f.severity === 'block' ? '❌' : '⚠️';
      lines.push(`- ${icon} **[${f.rule}]** \`${f.file}\`：${f.messageZh}`);
      if (f.fixHintZh) {
        lines.push(`  - 修复建议：${f.fixHintZh}`);
      }
    }
  } else {
    lines.push('', '未发现安全红线、敏感泄露或代码膨胀问题。');
  }
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  const opts = {
    base: '',
    full: false,
    allowGovernance: false,
    allowDeps: false,
    maxFiles: 12,
    maxLines: 900,
    json: false,
    jsonOut: '',
    markdown: false,
    output: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base' && argv[i + 1]) opts.base = argv[++i];
    else if (a === '--full') opts.full = true;
    else if (a === '--allow-governance') opts.allowGovernance = true;
    else if (a === '--allow-deps') opts.allowDeps = true;
    else if (a === '--max-files' && argv[i + 1]) opts.maxFiles = Number(argv[++i]);
    else if (a === '--max-lines' && argv[i + 1]) opts.maxLines = Number(argv[++i]);
    else if (a === '--json') opts.json = true;
    else if (a === '--json-out' && argv[i + 1]) opts.jsonOut = argv[++i];
    else if (a === '--markdown') opts.markdown = true;
    else if (a === '--output' && argv[i + 1]) opts.output = argv[++i];
  }
  return opts;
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
  try {
    runGit(cwd, ['rev-parse', '--verify', 'origin/main']);
    return 'origin/main';
  } catch {
    return 'HEAD';
  }
}

function parseUnifiedZeroDiff(diffText) {
  const files = new Set();
  const addedLinesByFile = {};
  let currentFile = '';

  for (const rawLine of String(diffText || '').split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      currentFile = '';
      continue;
    }
    if (rawLine.startsWith('+++ b/')) {
      currentFile = normPath(rawLine.slice(6).trim());
      files.add(currentFile);
      if (!addedLinesByFile[currentFile]) addedLinesByFile[currentFile] = [];
      continue;
    }
    if (rawLine.startsWith('+++ /dev/null')) {
      currentFile = '';
      continue;
    }
    if (currentFile && rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      addedLinesByFile[currentFile].push(rawLine.slice(1));
    }
  }
  return { files: Array.from(files), addedLinesByFile };
}

function listFilesRecursive(dirPath, rootDir) {
  const results = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, rootDir));
    } else if (entry.isFile()) {
      results.push(normPath(path.relative(rootDir, full)));
    }
  }
  return results;
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function readJsonSafe(raw) {
  try {
    if (!raw) return null;
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function main() {
  const cwd = process.cwd();
  const opts = parseArgs(process.argv.slice(2));
  const baseRef = opts.base || resolveDefaultBase(cwd);

  const diffRaw = runGit(cwd, ['diff', '--unified=0', baseRef], true);
  const { files: diffFiles, addedLinesByFile } = parseUnifiedZeroDiff(diffRaw);

  const statusRaw = runGit(cwd, ['status', '--porcelain'], true);
  const untrackedFiles = [];
  const allChangedSet = new Set(diffFiles);

  for (const line of statusRaw.split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    const code = line.slice(0, 2);
    let filePart = line.slice(3).trim();
    if (filePart.includes(' -> ')) {
      filePart = filePart.split(' -> ').pop().trim();
    }
    filePart = filePart.replace(/^"|"$/g, '');
    const norm = normPath(filePart);
    if (!norm) continue;
    if (code === '??') {
      untrackedFiles.push(norm);
    }
    allChangedSet.add(norm);
  }

  const fileContents = {};
  for (const rel of untrackedFiles) {
    const full = path.join(cwd, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile() && !JUNK_EXT_RE.test(rel)) {
      const content = readTextSafe(full);
      if (content !== null) {
        fileContents[rel] = content;
        addedLinesByFile[rel] = content.split(/\r?\n/);
      }
    }
  }

  for (const rel of allChangedSet) {
    if (fileContents[rel] !== undefined) continue;
    const full = path.join(cwd, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile() && !JUNK_EXT_RE.test(rel)) {
      const content = readTextSafe(full);
      if (content !== null) {
        fileContents[rel] = content;
      }
    }
  }

  // Always check preload sandbox
  const preloadFull = path.join(cwd, 'src/main/preload.ts');
  if (fs.existsSync(preloadFull) && fileContents['src/main/preload.ts'] === undefined) {
    const preloadText = readTextSafe(preloadFull);
    if (preloadText !== null) fileContents['src/main/preload.ts'] = preloadText;
  }

  if (opts.full) {
    for (const rel of [
      ...listFilesRecursive(path.join(cwd, 'src'), cwd),
      ...listFilesRecursive(path.join(cwd, 'scripts'), cwd),
    ]) {
      if (fileContents[rel] !== undefined) continue;
      if (!/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(rel)) continue;
      const text = readTextSafe(path.join(cwd, rel));
      if (text !== null) fileContents[rel] = text;
    }
  }

  const headPkg = readJsonSafe(readTextSafe(path.join(cwd, 'package.json')));
  const basePkgRaw = runGit(cwd, ['show', `${baseRef}:package.json`], true);
  const basePkg = readJsonSafe(basePkgRaw);

  const report = analyzeReviewInput({
    changedFiles: Array.from(allChangedSet),
    addedLinesByFile,
    fileContents,
    basePkg,
    headPkg,
    options: {
      full: opts.full,
      allowGovernance: opts.allowGovernance,
      allowDeps: opts.allowDeps,
      maxFiles: opts.maxFiles,
      maxLines: opts.maxLines,
    },
  });

  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
    fs.writeFileSync(opts.jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  const markdownText = formatReviewMarkdown(report);
  if (opts.output) {
    fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
    fs.writeFileSync(opts.output, markdownText, 'utf8');
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else if (opts.markdown) {
    process.stdout.write(markdownText);
  } else {
    process.stdout.write(markdownText);
  }

  process.exit(report.verdict === 'BLOCK' ? 2 : 0);
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main();
}
