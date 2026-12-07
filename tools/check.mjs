// 发版前和 GitHub 上每次推送都跑的静态检查（不需要酒馆）：
// 1. 每个 .js 文件语法正确；
// 2. 扩展内部的具名导入（import { a, b } from './x.js'）在 x.js 里都真的导出了；
// 3. manifest.json 能解析、版本号是 x.y.z。
//
// 为什么第 2 条要单独查：浏览器加载 ES 模块时，只要有一个名字对不上，整个扩展就加载失败、面板直接消失，
// 而 `node --check` 只查语法，查不出这种错。改了导出名、挪了函数之后最容易漏。
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(root).filter(name => name.endsWith('.js'));
const problems = [];

for (const file of files) {
    try {
        // 用 --input-type=module 读源码：扩展文件全是 ES 模块，按 CommonJS 查会把 import 语句当成错
        execFileSync(process.execPath, ['--check', '--input-type=module'], { input: readFileSync(join(root, file)), stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (error) {
        problems.push(`${file}：语法错误\n${String(error.stderr ?? error.message).trim()}`);
    }
}

/** 一个文件导出的名字。只认这几种写法，扩展里也只用这几种。 */
function exportsOf(source) {
    const names = new Set();
    for (const match of source.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(match[1]);
    for (const match of source.matchAll(/export\s*\{([^}]*)\}/g)) {
        for (const part of match[1].split(',')) {
            const name = part.trim().split(/\s+as\s+/).pop()?.trim();
            if (name) names.add(name);
        }
    }
    return names;
}

const exported = new Map(files.map(file => [file, exportsOf(readFileSync(join(root, file), 'utf8'))]));
for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/([^']+)'/g)) {
        const target = match[2];
        if (!exported.has(target)) {
            problems.push(`${file}：引用了不存在的文件 ./${target}`);
            continue;
        }
        for (const part of match[1].split(',')) {
            const name = part.trim().split(/\s+as\s+/)[0]?.trim();
            if (name && !exported.get(target).has(name)) problems.push(`${file}：./${target} 没有导出 ${name}`);
        }
    }
}

try {
    const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
    if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version))) problems.push(`manifest.json：版本号「${manifest.version}」不是 x.y.z`);
    if (!files.includes(manifest.js)) problems.push(`manifest.json：入口 ${manifest.js} 不存在`);
} catch (error) {
    problems.push(`manifest.json：${error.message}`);
}

if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} 个问题。`);
    process.exit(1);
}
console.log(`检查通过：${files.length} 个文件，语法、内部导入、manifest 都没问题。`);
