// 独立审稿：单独发一次请求，不带聊天记录，结果显示在弹窗里，不进对话。
// 审稿意见可以一键插进输入框，让写作模型在原对话里按意见改。
import { loadWorldInfo } from './st-api.js';
import { assertSameChat, readBook } from './world-state.js';
import { REVIEW_INSTRUCTIONS, buildReviewRequest, futurePlan, reviewContext, reviewLength, revisionPrompt } from './discussion.js';
import { messageText, textReader } from './textfilter.js';
import { futureEchoes, normalizeForMatch, quoteFound, reviewQuotes } from './evidence.js';
import { findProfile, runTask } from './llm.js';
import { getRoute } from './settings.js';
import { getPromptExtra, withChatExtra } from './prompt-extras.js';
import { buildRoutePicker } from './route-picker.js';
import { createKeeper, savedTime } from './dialog-results.js';
import { formatCard, leadingChapter, nextCard, readVolume } from './volume.js';
import { isLight, positionText, readRules } from './book-rules.js';
import { LIGHT_REVIEW_INSTRUCTIONS, readLooks } from './light.js';
import { baseBookName } from './backup-data.js';
import { countChars, parseWords } from './wordcount.js';
import { looksLikeReview } from './autopilot-logic.js';

const GUIDE_LIMIT = 8000;

/**
 * 作者的写作规范：写作角色绑的主世界书（跨书共用的那本）。写正文时它会一直跟着发，
 * 审稿不带它的话，「查文风」只能凭模型自己的审美，和作者定的规范对不上。
 * 取常驻条目；一条常驻都没有时退回全部启用的条目，总长截到 GUIDE_LIMIT 字。
 */
async function writingGuide(context, novelBook) {
    const name = context.characters?.[context.characterId]?.data?.extensions?.world;
    if (!name || name === novelBook) return [];
    try {
        // 走酒馆自己的缓存：插件从不写这本书，酒馆写正文时发给模型的也是缓存里这份；以前每次审稿都去服务器整本读
        const book = await loadWorldInfo(name);
        if (!book?.entries) return [];
        const enabled = Object.values(book.entries).filter(entry => entry && !entry.disable && String(entry.content ?? '').trim());
        const constant = enabled.filter(entry => entry.constant);
        const picked = [];
        let total = 0;
        for (const entry of constant.length ? constant : enabled) {
            const content = String(entry.content);
            if (total + content.length > GUIDE_LIMIT) break;
            picked.push({ title: entry.comment, content });
            total += content.length;
        }
        return picked;
    } catch (error) {
        console.warn('[novel-writing-workflow] 读取写作规范失败，审稿不带它。', error);
        return [];
    }
}

/** 本书设置在主书里（重写时对话绑的是工作副本）。读不到就不带，不挡审稿 */
async function bookSettings(context, name, book) {
    try {
        const base = baseBookName(name);
        const data = base === name ? book : await readBook(context, base);
        const rules = readRules(data);
        // 轻量模式：审稿换一套标准（看点写足、不重复、人设），要带上已用的花样
        return { position: positionText(rules), write: rules.write, voice: rules.voice, light: isLight(rules), used: isLight(rules) ? readLooks(data).used : '' };
    } catch (error) {
        console.warn('[novel-writing-workflow] 读取本书设置失败，审稿不带它。', error);
        return {};
    }
}

function routeLabel(context, taskId) {
    const { profileId } = getRoute(context, taskId);
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

/**
 * 发一次独立审稿请求。审稿弹窗和自动写作共用：请求内容（写作规范、后续安排、相关条目）只在这里拼一份。
 * 返回审稿意见，以及查「照抄后续章节卡」用的原句来源和给状态栏的附带说明。
 */
export async function runReview(context, target, chapterText, cardText, { signal = null, onProgress = null, onResend = null } = {}) {
    assertSameChat(target, context);
    const book = await readBook(context, target.name);
    const guide = await writingGuide(context, target.name);
    const volume = readVolume(context);
    // 认不出正文章号时按进度当作下一章：审稿多半就是审刚写完、还没定稿的那章
    const number = leadingChapter(chapterText) ?? nextCard(volume)?.number ?? null;
    const future = futurePlan(book, volume, number);
    const settings = await bookSettings(context, target.name, book);
    // 衔接资料要按章扫两遍对话：正文只清理一次
    const continuity = reviewContext({ chat: context.chat, volume, number, textOf: textReader(context) });
    const request = buildReviewRequest(book, chapterText, cardText, guide, future.text, {
        ...settings, style: volume.style, setting: future.setting,
        previousEnding: continuity.previousEnding, recent: continuity.recent, pending: continuity.pending,
    });
    let raw = '';
    const text = String(await runTask(context, 'review', {
        system: settings.light ? LIGHT_REVIEW_INSTRUCTIONS : REVIEW_INSTRUCTIONS, user: request.user, signal, onProgress, onResend, onRaw: value => { raw = value; },
        format: '逐条列出问题，必查项在前、同类按严重程度（位置：「正文原句」、问题、影响、修改建议），最后一行写总体判断。',
    })).trim();
    const extras = [`${request.related} 个相关条目`];
    extras.push(guide.length ? `${guide.length} 条写作规范` : '没有找到写作规范');
    if (future.setting) extras.push('全书设定与时间线');
    if (future.hasOutline || future.cards) extras.push(`后续安排（${[future.hasOutline ? '总纲' : '', future.cards ? `${future.cards} 张后续章节卡` : ''].filter(Boolean).join('、')}）`);
    if (continuity.previousEnding) extras.push('上一章结尾');
    if (continuity.recent) extras.push(`${continuity.recent.split('\n').length} 章摘要`);
    if (continuity.pendingChapters.length) extras.push(`还没定稿的第 ${continuity.pendingChapters.join('、')} 章`);
    // 截掉的常常正是排在后面的时间线、和现实不同的设定：审稿可能把作者有意的设定当成错误，要让作者知道
    // 不再一律建议「放进核心设定」：核心设定每章都发给写作模型，后面才发生的改动放进去等于提前剧透
    const warnings = future.settingCut ? [`全书总纲第一卷之前的设定太长（审稿最多带 10 万字），后面约 ${future.settingCut} 字没带给审稿；和现实、史实不同的设定要挪到总纲前面，开书时就成立的也可以精简后放进核心设定`] : [];
    return { text, raw, futureSources: future.sources, extras, warnings };
}

export async function showReviewDialog({ getContext, notice, target, chapterText, insertRevision }) {
    const root = document.createElement('section');
    root.className = 'novel-workflow-archive';
    root.innerHTML = `
        <h3>独立审稿</h3>
        <p class="novel-workflow-hint">单独发一次请求：只给本章正文、章节卡、作品设定、本章涉及的条目和你的写作规范（写作角色绑的主世界书），以及上一章结尾、本卷前几章摘要、还没定稿的章节，不带聊天过程。
        审稿模型看不到写作过程，才不会顺着写作时的思路替正文找理由。建议在下面「模型」一行给它选一个和写正文不同的模型。</p>
        <p class="novel-workflow-hint">另外附上「后续安排」（全书总纲和本卷本章之后的章节卡），只给审稿模型看，用来查人物有没有提前知道暗线、正文有没有提前写出后面的事；写作模型看不到这部分。</p>
        <label>待审正文<textarea data-text class="text_pole" rows="6"></textarea></label>
        <label>章节卡 <span class="novel-workflow-hint">按正文标题的章号从本卷大纲里取，可修改</span>
            <textarea data-card class="text_pole" rows="4"></textarea>
        </label>
        <div class="novel-workflow-actions">
            <button data-run type="button" class="menu_button">开始审稿</button>
            <button data-restore type="button" class="menu_button" hidden>看上次的审稿意见</button>
            <span data-run-status role="status" aria-live="polite"></span>
        </div>
        <label>审稿意见 <span class="novel-workflow-hint">可删掉不同意的条目再插入</span>
            <textarea data-review class="text_pole" rows="10" placeholder="审稿后显示在这里"></textarea>
        </label>
        <details data-raw-box hidden><summary>审稿模型的原始输出</summary>
            <p class="novel-workflow-hint">模型返回的原文，没去掉思考过程、没过酒馆正则。上面的审稿意见是处理后的版本，觉得意见缺了一截或不对劲时拿来对照。</p>
            <textarea data-raw class="text_pole" rows="10" readonly></textarea>
        </details>
        <div data-checks class="novel-workflow-evidence"></div>
        <div class="novel-workflow-actions">
            <button data-insert type="button" class="menu_button" disabled>插入输入框，让写作模型按意见修改</button>
            <button data-copy type="button" class="menu_button" disabled>复制意见</button>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const text = $('[data-text]');
    const card = $('[data-card]');
    const review = $('[data-review]');
    const run = $('[data-run]');
    const runStatus = $('[data-run-status]');
    const insert = $('[data-insert]');
    const copy = $('[data-copy]');
    const checks = $('[data-checks]');
    const rawBox = $('[data-raw-box]');
    const rawText = $('[data-raw]');
    // 本次审稿用到的后续章节卡原句：意见被编辑后插入前要再查一遍有没有照抄
    let futureSources = [];

    function fillCard() {
        const volume = readVolume(getContext());
        const number = leadingChapter(text.value);
        const match = volume.cards.find(item => item.number === number);
        card.value = match ? formatCard(volume, match) : '';
    }
    text.value = chapterText;
    fillCard();
    runStatus.textContent = chapterText ? '已填入最近一章 AI 回复。' : '把要审的正文贴进来。';

    let busy = false;
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });

    const picker = buildRoutePicker(getContext, ['review'], { busy: () => busy });
    run.parentElement.before(picker.root);

    function refresh() {
        picker.refresh();
        run.disabled = text.disabled = card.disabled = busy;
        insert.disabled = copy.disabled = busy || !review.value.trim();
    }
    review.addEventListener('input', refresh);

    function note(text, tone = '') {
        const line = document.createElement('div');
        line.className = 'novel-workflow-hint';
        if (tone) line.dataset.tone = tone;
        line.textContent = text;
        checks.append(line);
    }

    /**
     * 审完稿本地查两件事：「位置」引用的原句是不是真在正文里（找不到多半是审稿模型记错了位置，
     * 照着改会改错地方）；意见里有没有照抄后续章节卡（插进输入框就等于把后面的剧情告诉了写作模型）。
     */
    function runChecks() {
        checks.replaceChildren();
        const opinion = review.value;
        if (!opinion.trim()) return;
        // 审稿时给模型的就是这个数：意见里说的篇幅和它对不上时，作者一眼能看出来
        const length = reviewLength(text.value, card.value);
        note(length.text, length.check.under ? 'warn' : '');
        const haystack = normalizeForMatch(text.value);
        const quotes = reviewQuotes(opinion);
        const missing = quotes.filter(quote => !quoteFound(quote, haystack, { normalized: true }));
        if (quotes.length && !missing.length) note(`意见里引用的 ${quotes.length} 处原句都在正文里找到了。`);
        if (missing.length) {
            note(`意见里有 ${missing.length} 处「位置」在正文里找不到，可能是审稿模型记错了，修改前先核对：`, 'warn');
            for (const quote of missing) note(`✗「${quote}」`, 'warn');
        }
        const echoes = futureEchoes(opinion, futureSources);
        if (echoes.length) {
            note('意见里照抄了后续章节卡的内容，插进输入框会把后面的剧情提前告诉写作模型，建议先删掉：', 'warn');
            for (const echo of echoes) note(`「${echo}」`, 'warn');
        }
    }
    review.addEventListener('change', runChecks);
    text.addEventListener('change', fillCard);

    run.addEventListener('click', () => void keeper.run(async () => {
        const chapter = text.value.trim();
        if (!chapter) {
            runStatus.textContent = '请先填入待审正文。';
            return '';
        }
        busy = true;
        restoreButton.hidden = true;
        refresh();
        const context = getContext();
        runStatus.textContent = `正在用${routeLabel(context, 'review')}审稿…`;
        try {
            const result = await runReview(context, target, chapter, card.value.trim());
            futureSources = result.futureSources;
            review.value = result.text;
            rawText.value = result.raw;
            rawBox.hidden = !result.raw;
            // 自动写本卷遇到这种回复会重审；手动时交给作者判断，但要说出来，别让人以为「没意见」
            const warnings = looksLikeReview(result.text) ? result.warnings : ['回复里没有总体判断，也没列出问题，可能没审完，建议看一下原始输出后重审', ...result.warnings];
            runStatus.textContent = `审稿完成（附带了 ${result.extras.join('，')}）。${warnings.length ? ` ${warnings.join('；')}。` : ''}`;
            runStatus.dataset.tone = warnings.length ? 'warn' : '';
            runChecks();
            generated = { message: runStatus.textContent, warn: warnings.length > 0 };
            await keeper.save();
            return '';
        } catch (error) {
            return runStatus.textContent = error.message || '审稿失败，请重试。';
        } finally {
            busy = false;
            refresh();
        }
    }));

    // 上次关掉前的意见：原始输出常带几万字思考过程，不存。查照抄用的后续章节卡按现在的本卷大纲重新取
    let generated = null;
    const keeper = createKeeper({
        getContext, kind: 'review', busy: () => busy,
        collect: () => generated && review.value.trim() ? { ...generated, text: text.value, card: card.value, review: review.value } : null,
    });
    const restoreButton = $('[data-restore]');
    async function restore(saved) {
        text.value = String(saved.text ?? '');
        card.value = String(saved.card ?? '');
        review.value = String(saved.review ?? '');
        rawBox.hidden = true;
        generated = { message: saved.message, warn: saved.warn };
        try {
            const context = getContext();
            const volume = readVolume(context);
            const number = leadingChapter(text.value) ?? nextCard(volume)?.number ?? null;
            futureSources = futurePlan(await readBook(context, target.name), volume, number).sources;
        } catch (error) {
            console.warn('[novel-writing-workflow] 恢复审稿意见时没取到后续章节卡，照抄检查跳过。', error);
        }
        runStatus.textContent = `已恢复上次的审稿意见（${savedTime(saved)}），没有重新请求。${saved.message ?? ''}`;
        runStatus.dataset.tone = saved.warn ? 'warn' : '';
        runChecks();
        refresh();
    }
    const lock = value => { busy = value; refresh(); };
    const say = value => { runStatus.textContent = value; };
    restoreButton.addEventListener('click', () => {
        restoreButton.hidden = true;
        void keeper.open({ lock, note: say, restore });
    });

    let inserting = false;
    insert.addEventListener('click', async () => {
        // 确认框开着时再点一次会排出第二个确认框，两个都点「确定」就插入两遍
        if (inserting) return;
        inserting = true;
        try {
            runChecks();
            const echoes = futureEchoes(review.value, futureSources);
            if (echoes.length) {
                const ok = await getContext().Popup.show.confirm('审稿意见里有后续剧情', `意见里照抄了后续章节卡的内容（如「${echoes[0]}」），插进输入框会把后面的剧情提前告诉写作模型。仍要插入吗？`);
                if (!ok) return;
            }
        } finally {
            inserting = false;
        }
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        // 字数取自弹窗里的章节卡（用户可能改过），不另去大纲里找
        const words = parseWords(card.value.match(/字数[｜|:：]\s*(.+)/)?.[1]);
        await insertRevision(withChatExtra(revisionPrompt(review.value.trim(), words, countChars(text.value)), getPromptExtra(getContext(), 'revise')));
    });

    copy.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(review.value);
            notice('审稿意见已复制。', 'success');
        } catch {
            review.select();
            notice('浏览器不允许直接复制，已选中文字，请手动复制。', 'warning');
        }
    });

    refresh();
    void keeper.open({
        lock,
        note: say,
        restore: async saved => {
            // 自动填进来的正文和上次审的是同一版才直接恢复；改过一版了就不擅自换掉，给个按钮
            const filled = String(chapterText ?? '').trim();
            if (!filled || String(saved.text ?? '').trim() === filled) return void await restore(saved);
            restoreButton.hidden = false;
            restoreButton.title = savedTime(saved);
            runStatus.textContent = '已填入最近一章 AI 回复。上次审的是另一版正文，那份意见还在，点右边按钮可以看。';
        },
    });
    await popup.show();
    void keeper.close();
}
