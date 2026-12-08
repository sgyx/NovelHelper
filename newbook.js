// 新建小说世界书：第一步通读整段讨论整理「定案 / 未定」，第二步按定案拆条目，创建后可直接开第一卷。
import {
    BORROW_BUILD_NOTE, BUILD_BOOK_INSTRUCTIONS, assertWritingChat, bindBook, createNovelBook, nameCurrentChat, proposedEntries,
} from './book-workflow.js';
import { BORROW_DIGEST_NOTE, DIGEST_INSTRUCTIONS, discussionTranscript, splitDigest } from './discussion.js';
import { leakedNames } from './chunking.js';
import { STYLE_TITLE } from './constants.js';
import { BOOK_RULES_TITLE } from './book-rules.js';
import { THREADS_TITLE } from './threads.js';
import { findProfile, runTask } from './llm.js';
import { getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { readVolume, writeVolume } from './volume.js';
import { messageText } from './textfilter.js';

function routeLabel(context, taskId) {
    const { profileId } = getRoute(context, taskId);
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

const charCount = text => [...String(text ?? '')].length;

// 停用条目在预览里说明用途：它们不按关键词触发，只写「停用」作者会以为生成错了
const DISABLED_NOTES = {
    [BOOK_RULES_TITLE]: '本书定位和写作要求，插件在排纲、写正文时取用',
    [THREADS_TITLE]: '各条线走到了哪一步，插件在排纲时带上、收卷时更新',
};

export async function showNewBookDialog({ getContext, notice, chat, latestReply, onOpenFirstVolume }) {
    const transcriptOf = context => discussionTranscript(context.chat, message => messageText(context, message));
    const transcript = transcriptOf(getContext());
    // 借设定开新书的对话（续写弹窗里「只借设定」填进来的）：整理定案、拆条目都要补一句说明，见 BORROW_DIGEST_NOTE
    const borrowed = readVolume(getContext()).borrowed;
    const root = document.createElement('section');
    root.className = 'novel-workflow-archive';
    root.innerHTML = `
        <h3>新建小说世界书</h3>
        <label>书名<input data-name class="text_pole"></label>
        <p data-borrowed class="novel-workflow-hint" hidden></p>
        <div class="novel-workflow-section">
            <h4>第一步：整理定案 <span data-transcript class="novel-workflow-hint"></span></h4>
            <span class="novel-workflow-hint">让 AI 通读本对话，只挑出确认过的方案，废案和没定论的事项分开列。也可以跳过这步，直接把定案资料贴到下面。</span>
            <div class="novel-workflow-actions">
                <button data-digest type="button" class="menu_button">从整段讨论整理定案</button>
                <span data-digest-status role="status" aria-live="polite"></span>
            </div>
            <details data-open hidden><summary>讨论中没有定论的事项（未放进定案资料，确认后可手动加进去）</summary>
                <pre class="novel-workflow-diff" data-open-text></pre>
            </details>
        </div>
        <label>定案资料 <span class="novel-workflow-hint">只保留定案的总纲、人物和世界设定；这是第二步的唯一依据</span>
            <textarea data-material class="text_pole" rows="8"></textarea>
        </label>
        <div class="novel-workflow-section">
            <h4>第二步：生成条目</h4>
            <div class="novel-workflow-actions">
                <button data-build type="button" class="menu_button">生成条目</button>
            </div>
            <div data-book-preview class="novel-workflow-book-preview"></div>
            <span data-leak class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-actions">
            <button data-create type="button" class="menu_button" disabled>创建并绑定</button>
            <button data-first type="button" class="menu_button" hidden>开第一卷</button>
            <span data-book-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const name = $('[data-name]');
    const material = $('[data-material]');
    const digest = $('[data-digest]');
    const digestStatus = $('[data-digest-status]');
    const build = $('[data-build]');
    const create = $('[data-create]');
    const first = $('[data-first]');
    const preview = $('[data-book-preview]');
    const status = $('[data-book-status]');
    const leakLine = $('[data-leak]');
    if (borrowed) {
        const note = $('[data-borrowed]');
        note.hidden = false;
        note.textContent = `这个对话借用了《${borrowed.title || '原作'}》的设定。整理定案时，最前面那条设定素材不算定案，只收讨论里确认保留或改造过的部分；`
            + `最稳的做法是先用「规划提示词 → 定案汇总」整理好、核对过，再贴进下面的定案资料。${borrowed.names?.length ? '生成的条目里如果出现原作人物的名字会提醒。' : ''}`;
    }

    $('[data-transcript]').textContent = transcript.count ? `本对话 ${transcript.count} 条消息、约 ${charCount(transcript.text)} 字` : '本对话还没有讨论内容';
    digest.disabled = !transcript.count;
    // 讨论很短时（比如只贴了一条定案）直接用最近一条回复；长讨论留空，引导先做第一步。
    if (transcript.count <= 2 && latestReply) {
        material.value = latestReply;
        status.textContent = '已填入最近一条 AI 回复，可换成完整的定案资料。';
    } else {
        status.textContent = transcript.count ? '先做第一步整理定案，或直接把定案资料贴进来。' : '把已经定案的设定和大纲贴进来。';
    }

    let busy = false;
    let saving = false;
    let savedName = '';
    let rows = [];
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !saving,
    });

    // 整理定案和生成条目是同一个任务（生成作品世界书），模型行放在两步上面，两步共用
    const picker = buildRoutePicker(getContext, ['buildBook'], { busy: () => busy });
    $('[data-borrowed]').after(picker.root);

    function refresh() {
        picker.refresh();
        const locked = busy || Boolean(savedName);
        build.disabled = name.disabled = material.disabled = locked;
        digest.disabled = locked || !transcript.count;
        create.disabled = busy || (!savedName && !rows.some(row => row.field.value.trim()));
        create.textContent = savedName ? '重试绑定' : '创建并绑定';
        for (const row of rows) row.field.readOnly = locked;
        // 原作人物名单：借设定时拿来查条目里有没有混进原作人物。不拦，只提醒（作者可能就是想留一个同名的）
        const leaked = leakedNames(rows.map(row => row.field.value).join('\n'), borrowed?.names);
        leakLine.dataset.tone = leaked.length ? 'warn' : '';
        leakLine.textContent = leaked.length ? `条目里出现了原作人物：${leaked.join('、')}。不想要的话在上面改掉或清空那一条。` : '';
    }

    function clearPreview() {
        rows = [];
        preview.replaceChildren();
    }

    material.addEventListener('input', () => {
        clearPreview();
        refresh();
        status.textContent = '定案资料已更新，请生成条目。';
    });

    digest.addEventListener('click', async () => {
        busy = true;
        refresh();
        const context = getContext();
        digestStatus.textContent = `正在用${routeLabel(context, 'buildBook')}通读讨论…`;
        try {
            assertWritingChat(chat, context);
            const result = await runTask(context, 'buildBook', { promptId: 'digest',
                system: borrowed ? `${DIGEST_INSTRUCTIONS}\n${BORROW_DIGEST_NOTE}` : DIGEST_INSTRUCTIONS,
                user: JSON.stringify({ 书名: name.value.trim() || '（未定）', 讨论记录: transcriptOf(context).text }),
                format: '先写一行「【定案】」，下面是分节整理的定案内容；再写一行「【未定】」，下面每条一行。',
                markers: ['【定案】', '【未定】'],
            });
            assertWritingChat(chat, getContext());
            const { settled, open, marked } = splitDigest(result);
            // 没有【定案】【未定】标记，多半是模型在接着讨论或写小说，不能直接当定案资料。
            if (!marked) throw new Error('模型没有按格式整理（缺少【定案】【未定】标记），可能是预设里的写作类条目压过了任务：点开上面「模型」一行下的「预设条目与回复长度」，改成「只带勾选的」、只留破限再试；也可以直接粘贴定案资料。');
            if (!settled) throw new Error('没有整理出定案内容，请重试或直接粘贴定案资料。');
            material.value = settled;
            clearPreview();
            $('[data-open]').hidden = !open;
            $('[data-open-text]').textContent = open;
            digestStatus.textContent = `已整理到下方，请核对并删掉不该有的内容${open ? '；没有定论的事项单独列在上面' : ''}。`;
            status.textContent = '核对定案资料后，点「生成条目」。';
        } catch (error) {
            digestStatus.textContent = error.message || '整理失败，请重试。';
        } finally {
            busy = false;
            refresh();
        }
    });

    build.addEventListener('click', async () => {
        const requestedName = name.value.trim();
        const source = material.value.trim();
        if (!requestedName || !source) {
            status.textContent = '请填写书名和定案资料。';
            return;
        }
        clearPreview();
        busy = true;
        refresh();
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            status.textContent = `正在用${routeLabel(context, 'buildBook')}根据定案资料生成世界书条目…`;
            const generated = await runTask(context, 'buildBook', {
                system: borrowed ? `${BUILD_BOOK_INSTRUCTIONS}\n${BORROW_BUILD_NOTE}` : BUILD_BOOK_INSTRUCTIONS,
                user: JSON.stringify({ 书名: requestedName, 定案资料: source }),
                json: true,
                format: '只输出一个 JSON 对象：{"settings":{"focus":"","pace":"","structure":"","plan":"","write":""},"foundation":"","lore":[{"title":"","keywords":[""],"content":""}],"outline":"","threads":[{"name":"","type":"","people":"","arc":"","status":""}]}，不要任何其他文字。',
            });
            assertWritingChat(chat, getContext());
            const specs = proposedEntries(generated);
            // 借设定时勾了「带上原作文风」：和续写一样加一条常驻的文风样本，清空就跳过
            if (borrowed?.styleSample) {
                specs.push({ title: STYLE_TITLE, keys: [], constant: true, content: `文风要点：${borrowed.style || '（模型没给，可自己补）'}\n\n原文节选（只用来模仿语感和节奏，不要照抄情节）：\n${borrowed.styleSample}` });
            }
            rows = specs.map(spec => {
                const label = document.createElement('label');
                label.textContent = `${spec.title}｜${spec.constant ? '常驻' : spec.disable ? DISABLED_NOTES[spec.title] ?? '插件自己取用' : spec.keys.join('、')}`;
                const field = document.createElement('textarea');
                field.className = 'text_pole';
                field.rows = spec.title === STYLE_TITLE || spec.disable ? 6 : 3;
                field.value = spec.content;
                field.addEventListener('input', refresh);
                label.append(field);
                preview.append(label);
                return { spec, field };
            });
            status.textContent = `已生成 ${rows.length} 条。可修改正文，清空某条可以跳过它。`;
        } catch (error) {
            status.textContent = error.message || '世界书生成失败，请重试。';
        } finally {
            busy = false;
            refresh();
        }
    });

    create.addEventListener('click', async () => {
        const requestedName = name.value.trim();
        if (!savedName && !requestedName) {
            status.textContent = '请输入世界书名称。';
            return;
        }
        busy = saving = true;
        refresh();
        status.textContent = '正在保存世界书和对话绑定…';
        try {
            if (!savedName) {
                const entries = rows.map(({ spec, field }) => ({ ...spec, content: field.value.trim() })).filter(entry => entry.content);
                savedName = await createNovelBook(getContext, chat, requestedName, entries);
            }
            await bindBook(getContext, chat, savedName);
            // 标记这是讨论对话：面板的下一步会变成「开第一卷」，而不是在讨论对话里直接排纲。
            await writeVolume(getContext(), { ...readVolume(getContext()), role: 'discussion' });
            const renameNote = await nameCurrentChat(getContext, { book: savedName, kind: 'discussion' });
            notice(`已创建「${savedName}」并绑定当前对话。${renameNote}`, renameNote ? 'warning' : 'success');
            status.textContent = '已创建并绑定。点「开第一卷」新开第一卷的写作对话；也可以关闭弹窗留在这里继续讨论。';
            create.hidden = true;
            first.hidden = false;
        } catch (error) {
            status.textContent = savedName ? `世界书「${savedName}」已保存。${error.message}` : error.message || '世界书保存失败。';
        } finally {
            busy = saving = false;
            refresh();
            if (savedName) {
                void getContext().updateWorldInfoList().catch(error => {
                    console.warn('[novel-writing-workflow] 世界书已保存，列表刷新失败。', error);
                });
            }
        }
    });

    first.addEventListener('click', async () => {
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        await onOpenFirstVolume();
    });

    refresh();
    await popup.show();
}
