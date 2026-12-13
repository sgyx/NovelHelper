// 开发知识库 doc/ 的自检（不需要酒馆）：
// 1. doc/index.json 每个分类的 doc_count 和实际 .md 篇数一致；
// 2. 每个 _index.json 列出的文件都存在，分类目录里没有漏收的 .md；
// 3. _index.json 里 sections 的标题在对应 .md 里真有这个「## 」小节；
// 4. 文档里用反引号写出的代码路径（xxx.js、tests/xxx.test.js、tools/xxx.mjs……）都能打开。
//
// 为什么要查第 4 条：文档写错路径比不写更糟 —— AI 按文档去找文件，找不到就会开始全仓盲扫，
// 或者干脆照着文档里的旧名字「补」一个出来。改名、拆文件之后最容易漏改文档。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const docRoot = join(root, 'doc');
const problems = [];

const index = JSON.parse(readFileSync(join(docRoot, 'index.json'), 'utf8'));
const mdFiles = [];

for (const category of index.categories) {
    const dir = join(docRoot, category.key);
    const indexPath = join(root, category.path);
    if (!existsSync(indexPath)) {
        problems.push(`缺少分类索引 ${category.path}`);
        continue;
    }
    const categoryIndex = JSON.parse(readFileSync(indexPath, 'utf8'));
    const listed = new Set(categoryIndex.documents.map(doc => doc.file));
    const actual = new Set(readdirSync(dir).filter(name => name.endsWith('.md')));
    for (const file of listed) if (!actual.has(file)) problems.push(`${category.key}/_index.json 列了不存在的文件：${file}`);
    for (const file of actual) if (!listed.has(file)) problems.push(`${category.key}/${file} 没有被 _index.json 收录`);
    if (category.doc_count !== actual.size) problems.push(`index.json 里 ${category.key} 的 doc_count 是 ${category.doc_count}，实际 ${actual.size} 篇`);
    for (const doc of categoryIndex.documents) {
        const file = join(dir, doc.file);
        if (!existsSync(file)) continue;
        mdFiles.push(file);
        const headings = new Set(readFileSync(file, 'utf8').split('\n').filter(line => line.startsWith('## ')).map(line => line.slice(3).trim()));
        for (const section of doc.sections ?? []) {
            if (!headings.has(section.title.trim())) problems.push(`${category.key}/${doc.file}：_index.json 里的小节「${section.title}」在文档里找不到`);
        }
    }
}

// 分类目录以外、直接放在 doc/ 下的文档（约定、待确认清单）也查路径
for (const name of readdirSync(docRoot)) if (name.endsWith('.md')) mdFiles.push(join(docRoot, name));

// 只认带目录或带扩展名的代码路径；doc/ 下的互链、含 < > * 的占位、URL 不查
const PATH_RE = /`([A-Za-z0-9_./-]+\.(?:js|mjs|css|json|yml|md))(?::\d+)?`/g;
for (const file of mdFiles) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(PATH_RE)) {
        const path = match[1];
        if (path.startsWith('doc/') || path.includes('://')) continue;
        if (!existsSync(join(root, path))) problems.push(`${file.slice(root.length + 1)}：路径 ${path} 不存在`);
    }
}

if (problems.length) {
    console.error(`知识库自检发现 ${problems.length} 个问题：\n${problems.map(item => `- ${item}`).join('\n')}`);
    process.exit(1);
}
console.log(`知识库自检通过：${index.categories.length} 个分类，${mdFiles.length} 篇文档。`);
