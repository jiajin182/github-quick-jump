// 自定义地址逻辑的断言测试：node tests/verify-custom.js
// 取出 content.js 中 'use strict' 到 buildWidget 之间的纯逻辑段求值，避免依赖 DOM。
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
const slice = src.slice(src.indexOf("'use strict';"), src.indexOf('function buildWidget'));
const ctx = new Function(
  slice +
    '; return { SERVICES, parseRepo, sanitizeCustom, activeServices, currentServiceId, setCustom: (v) => { customServices = v; } };'
)();

let failed = 0;
const check = (ok, msg) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
};

// 模板 URL 能否被 new URL 接受（占位符含花括号）
check(ctx.sanitizeCustom([{ label: 'A', template: 'https://example.com/{owner}/{repo}' }]).length === 1,
  'new URL 接受含 {owner}/{repo} 的模板');

// 基本过滤
const dirty = [
  { label: '  Trim Me  ', desc: '  看依赖  ', template: '  https://example.com/{owner}/{repo}  ' },
  { label: '', template: 'https://a.com/{repo}' },
  { label: 'NoTemplate', template: '' },
  { label: 'BadScheme', template: 'ftp://a.com/{repo}' },
  { label: 'Relative', template: '/{owner}/{repo}' },
  { label: 'JsUrl', template: 'javascript:alert(1)' },
  null,
  'not-an-object',
  { label: 'NoPlaceholder', template: 'https://dash.example.com' }
];
const cleaned = ctx.sanitizeCustom(dirty);
check(cleaned.length === 2, `脏数据过滤后剩 2 条（实际 ${cleaned.length}）`);
check(cleaned[0].label === 'Trim Me', 'label 已 trim');
check(cleaned[0].desc === '看依赖', 'desc 已 trim');
check(cleaned[1].label === 'NoPlaceholder', '无占位符的静态地址保留');
check(ctx.sanitizeCustom(null).length === 0, 'null -> []');
check(ctx.sanitizeCustom('x').length === 0, '非数组 -> []');

// id 唯一
const ids = cleaned.map((s) => s.id);
check(new Set(ids).size === ids.length, '自定义项 id 唯一');

// 模板替换
const custom = ctx.sanitizeCustom([
  { label: 'MyTool', desc: '看依赖图', template: 'https://example.com/{owner}/{repo}' },
  { label: 'Static', template: 'https://dash.example.com' }
]);
check(custom[0].url('vuejs', 'core') === 'https://example.com/vuejs/core', '模板替换 owner/repo');
check(custom[0].url('my org', 'my/repo') === 'https://example.com/my%20org/my%2Frepo', '占位符做了 URL 编码');
check(custom[1].url('vuejs', 'core') === 'https://dash.example.com', '静态地址不受占位符影响');

// activeServices 合并顺序：内置在前，自定义在后
ctx.setCustom([]);
check(ctx.activeServices().length === 12, `无自定义时 12 项（实际 ${ctx.activeServices().length}）`);
ctx.setCustom(custom);
const merged = ctx.activeServices();
check(merged.length === 14, `有 2 条自定义时 14 项（实际 ${merged.length}）`);
check(merged[12].label === 'MyTool' && merged[13].label === 'Static', '自定义项追加在内置项之后');
check(merged[0].id === 'gitdiagram' && merged[11].id === 'github', '内置 12 项顺序不变');
check(merged[12].custom === true && merged[0].custom === undefined, '仅自定义项带 custom 标记');

// 自定义项不参与「当前」判定
for (const host of ['github.com', 'deepwiki.com', 'stackblitz.com', 'zread.ai', 'zdoc.app', 'gitmcp.io', 'ossinsight.io', 'snyk.io']) {
  const current = ctx.currentServiceId(host);
  check(!custom.some((s) => s.id === current), `${host} 的「当前」项不是自定义项`);
}

// 新增内置服务的 URL 模板
const expectedUrls = {
  zread: 'https://zread.ai/vuejs/core',
  zdoc: 'https://www.zdoc.app/zh/vuejs/core',
  gitmcp: 'https://gitmcp.io/vuejs/core',
  ossinsight: 'https://ossinsight.io/analyze/vuejs/core',
  snyk: 'https://snyk.io/test/github/vuejs/core'
};
for (const [id, url] of Object.entries(expectedUrls)) {
  const svc = ctx.SERVICES.find((s) => s.id === id);
  check(svc && svc.url('vuejs', 'core') === url, `${id} 模板正确`);
}

// 各站点的「当前」判定；www 别名只保留实测确认为真实子域的
for (const [host, id] of Object.entries({
  'zread.ai': 'zread',
  'zdoc.app': 'zdoc',
  'www.zdoc.app': 'zdoc',
  'gitmcp.io': 'gitmcp',
  'www.gitmcp.io': 'gitmcp',
  'ossinsight.io': 'ossinsight',
  'snyk.io': 'snyk',
  'www.github1s.com': 'github1s',
  'www.deepwiki.com': 'deepwiki'
})) {
  check(ctx.currentServiceId(host) === id, `${host} 的「当前」项是 ${id}`);
}

// 会跳回主域、或被 GitHub 接管的域名一律不认作服务。前者浏览器落回主域后由主域匹配接管；
// 后者（www.github.dev）实际落在 github.com/codespaces/www，认了会把那个页面误判。
for (const host of [
  'www.snyk.io',
  'www.github.dev',
  'www.stackblitz.com',
  'www.github.com',
  'www.gitdiagram.com',
  'www.gitingest.com'
]) {
  check(ctx.currentServiceId(host) === null, `${host} 不被认作服务（实际 ${ctx.currentServiceId(host)}）`);
}

// URL 反解析：仓库页解析出 owner/repo，非仓库页返回 null
const parseCases = [
  ['github.com', '/vuejs/core', 'vuejs/core'],
  ['zread.ai', '/vuejs/core', 'vuejs/core'],
  ['zread.ai', '/trending', null],
  ['zdoc.app', '/zh/vuejs/core', 'vuejs/core'],
  ['zdoc.app', '/en/vuejs/core', 'vuejs/core'],
  ['www.zdoc.app', '/zh/trending', null],
  ['www.zdoc.app', '/zh', null],
  ['gitmcp.io', '/vuejs/core', 'vuejs/core'],
  ['www.gitmcp.io', '/vuejs/core', 'vuejs/core'],
  ['www.github1s.com', '/vuejs/core', 'vuejs/core'],
  ['www.deepwiki.com', '/vuejs/core', 'vuejs/core'],
  ['ossinsight.io', '/analyze/vuejs/core', 'vuejs/core'],
  ['ossinsight.io', '/analyze/vuejs', null],
  ['ossinsight.io', '/collections', null],
  ['snyk.io', '/test/github/vuejs/core', 'vuejs/core'],
  ['snyk.io', '/advisor/npm-package/vue', null],
  ['stackblitz.com', '/github/vuejs/core', 'vuejs/core']
];
for (const [host, pathname, want] of parseCases) {
  const info = ctx.parseRepo(host, pathname);
  const got = info ? `${info.owner}/${info.repo}` : null;
  check(got === want, `parseRepo(${host}${pathname}) -> ${want}（实际 ${got}）`);
}

console.log(`\n${failed === 0 ? 'ALL PASS' : failed + ' FAILED'}`);
process.exit(failed === 0 ? 0 : 1);
