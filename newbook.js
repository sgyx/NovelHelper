// 新建小说世界书：第一步通读整段讨论整理「定案 / 未定」，第二步按定案拆条目，创建后可直接开第一卷。
import {
    BORROW_BUILD_NOTE, BUILD_BOOK_INSTRUCTIONS, assertWritingChat, bindBook, createNovelBook, nameCurrentChat, proposedEntries,
} from './book-workflow.js';
import { BORROW_DIGEST_NOTE, DIGEST_INSTRUCTIONS, discussionTranscript, splitDigest } from './discussion.js';
import { attachmentNote, loadAttachments } from './attachments.js';
import { leakedNames } from './chunking.js';
import { OUTLINE_KEY, RECAP_TITLE, STATE_TITLE, STYLE_TITLE } from './constants.js';
import { ADAPT_BUILD_NOTE, ADAPT_REVISE_NOTE, parseAdaptKeep } from './adapt.js';
import { BOOK_RULES_TITLE, formatRules, mergeMigrated, parseRules } from './book-rules.js';
import { readSourceBook, sourceBookProblem } from './world-state.js';
import {
    SECRET_BATCH, SECRET_SPLIT_INSTRUCTIONS, WB_BUILD_NOTE, WB_DIGEST_NOTE, applySecretSplits, buildCopy, insertSecrets, parseSecretSplit, readFromBook, secretCandidates,
} from './wb-check.js';
import { THREADS_TITLE } from './threads.js';
import { findProfile, runTask, taskPromptText } from './llm.js';
import { getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { VOLUME_KEY, readVolume, writeVolume } from './volume.js';
import { buildFor, digestStatus as savedDigestStatus, discussionCount, packRevision, pastedMismatch, readNewBook, sourceKey } from './newbook-state.js';
import { filterOutput, messageText } from './textfilter.js';
import { diffSentences } from './lore.js';
import {
    DESTINATIONS, DRAFT_BUILD_INSTRUCTIONS, DRAFT_REVISE_AGAIN_NOTE, DRAFT_REVISE_INSTRUCTIONS, assembleOutline, draftForModel, joinDraft, mergeDraft, parseDraftMap, readJson, readRevision,
    reviseRange, revisionStatus, revisionSummary, secretsBlock, splitDraft,
} from './draft.js';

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
    // 消息上的附件（酒馆「附加文件」）要另外取内容拼进讨论记录，见 attachments.js。开弹窗时取一次，每次整理前再取一次
    let attached = await loadAttachments(getContext());
    const transcriptOf = (context, range = {}) => discussionTranscript(context.chat, message => messageText(context, message), { ...range, files: attached.files });
    // 只要条数时不拼整段讨论（几百条消息、附件里整份大纲时拼一遍不便宜）
    const countOf = context => discussionCount(context.chat, message => messageText(context, message), { files: attached.files });
    const draft = readVolume(getContext()).draft;
    // 上次没建完的中间结果（定案资料、生成的条目），见 newbook-state.js
    const saved = readNewBook(readVolume(getContext()).newBook);
    const transcript = transcriptOf(getContext());
    // 借设定开新书的对话（续写弹窗里「只借设定」填进来的）：整理定案、拆条目都要补一句说明，见 BORROW_DIGEST_NOTE
    const borrowed = readVolume(getContext()).borrowed;
    // 用现成世界书开书（剧情模式）的讨论：只补缺的，建书时在原书的副本上加条目，见 wb-check.js
    const fromBook = readFromBook(readVolume(getContext()).fromBook);
    const root = document.createElement('section');
    root.className = 'novel-workflow-archive';
    root.innerHTML = `
        <h3>新建小说世界书</h3>
        <label>书名<input data-name class="text_pole"></label>
        <p data-borrowed class="novel-workflow-hint" hidden></p>
        <div class="novel-workflow-section">
            <h4><span data-step1>第一步：整理定案</span> <span data-transcript class="novel-workflow-hint"></span></h4>
            <span data-step1-hint class="novel-workflow-hint">让 AI 通读本对话，只挑出确认过的方案，废案和没定论的事项分开列。也可以跳过这步，直接把定案资料贴到下面。</span>
            <p data-attach class="novel-workflow-hint" hidden></p>
            <div class="novel-workflow-actions">
                <button data-digest type="button" class="menu_button">从整段讨论整理定案</button>
                <span data-digest-status role="status" aria-live="polite"></span>
            </div>
            <details data-open hidden><summary>讨论中没有定论的事项（未放进定案资料，确认后可手动加进去）</summary>
                <pre class="novel-workflow-diff" data-open-text></pre>
            </details>
            <details data-draft-diff hidden><summary>和改之前对比</summary>
                <pre class="novel-workflow-diff" data-draft-diff-text></pre>
            </details>
        </div>
        <label><span data-material-label>定案资料</span> <span data-material-hint class="novel-workflow-hint">只保留定案的总纲、人物和世界设定；这是第二步的唯一依据</span>
            <textarea data-material class="text_pole" rows="8"></textarea>
        </label>
        <div class="novel-workflow-section">
            <h4>第二步：生成条目</h4>
            <div class="novel-workflow-actions">
                <button data-build type="button" class="menu_button">生成条目</button>
                <button data-copy-prompt type="button" class="menu_button">复制提示词</button>
            </div>
            <details data-manual><summary>粘贴模型的回复（在别的对话里生成时用）</summary>
                <p class="novel-workflow-hint">点「复制提示词」，新开一个对话贴进去发送，等模型回复完，点那条回复的「复制」按钮，再回到现在这个对话、打开这个弹窗贴到下面。回复长度按酒馆的「最大回复长度」算，条目多时先调大。</p>
                <textarea data-prompt class="text_pole" rows="6" readonly hidden></textarea>
                <textarea data-reply class="text_pole" rows="6" placeholder="把模型的整条回复贴到这里"></textarea>
                <div class="novel-workflow-actions">
                    <button data-read-reply type="button" class="menu_button">读取回复</button>
                    <span data-manual-status role="status" aria-live="polite"></span>
                </div>
            </details>
            <div data-map class="novel-workflow-draft-map" hidden></div>
            <div data-secrets class="novel-workflow-section" hidden></div>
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
    const copyPrompt = $('[data-copy-prompt]');
    const manual = $('[data-manual]');
    const reply = $('[data-reply]');
    const readReply = $('[data-read-reply]');
    const manualStatus = $('[data-manual-status]');
    const create = $('[data-create]');
    const first = $('[data-first]');
    const preview = $('[data-book-preview]');
    const status = $('[data-book-status]');
    // 整理定案、落修改、生成条目、拆分秘密都要解析模型的结构化回复；报「缺少字段」「没有返回可读取的」时作者要能看到原文
    const digestRaw = rawOutputBox().place(digestStatus);
    const bookRaw = rawOutputBox().place(status);
    // 秘密那一块每次都重画，原文框只建一个，重画时挪过去
    const secretsRaw = rawOutputBox();
    const leakLine = $('[data-leak]');
    if (borrowed) {
        const note = $('[data-borrowed]');
        note.hidden = false;
        note.textContent = `这个对话借用了《${borrowed.title || '原作'}》的设定。整理定案时，最前面那条设定素材不算定案，只收讨论里确认保留或改造过的部分；`
            + `最稳的做法是先用「规划提示词 → 定案汇总」整理好、核对过，再贴进下面的定案资料。${borrowed.names?.length ? '生成的条目里如果出现原作人物的名字会提醒。' : ''}`;
    }

    if (fromBook) {
        const note = $('[data-borrowed]');
        note.hidden = false;
        note.textContent = `这个对话在《${fromBook.source}》的设定上开书。原书的设定建书时按体检结果原样复制（{{user}} 换成${fromBook.protagonist || '主角'}），`
            + '这里只生成缺的：本书设置、全书总纲、故事线和讨论里新加的人物。原书条目里写了隐藏真相的，生成条目后可以把秘密拆进总纲的信息差。';
    }
    if (saved.name) name.value = saved.name;
    // live：刚拼好的讨论记录。打开弹窗时上面已经拼过一次（同一个对话、同一批附件），传进来不再拼第二遍
    function showAttach(live = transcriptOf(getContext())) {
        const note = $('[data-attach]');
        note.textContent = attachmentNote(attached, { suggestDraft: !draft });
        note.hidden = !note.textContent;
        note.dataset.tone = attached.failed.length ? 'warn' : '';
        $('[data-transcript]').textContent = live.count
            ? `本对话 ${live.count} 条消息${live.attachments ? `（含 ${live.attachments} 个附件）` : ''}、约 ${charCount(live.text)} 字`
            : '本对话还没有讨论内容';
    }
    showAttach(transcript);
    digest.disabled = !transcript.count;
    // 导入了大纲底稿的对话（draft.js）：第一步把讨论里的修改落到底稿上，第二步按节归位，总纲用原文拼
    if (draft) {
        $('[data-step1]').textContent = '第一步：把讨论里的修改落到底稿上';
        $('[data-step1-hint]').textContent = '让 AI 通读本对话，把定下的修改按节落到导入的底稿上：只改讨论里定下的节，其余逐字保留。没讨论过要改什么就跳过这步。';
        digest.textContent = '把讨论里的修改落到底稿上';
        $('[data-material-label]').textContent = '大纲';
        $('[data-material-hint]').textContent = `导入的底稿${draft.title ? `《${draft.title}》` : ''}，改过的话是改后的版本；第二步按它分节归位，可以直接在这里改`;
        $('[data-build]').textContent = '归位并生成条目';
        const revision = readRevision(draft);
        material.value = revision?.text ?? draft.text;
        if (!name.value) name.value = saved.name || draft.title || '';
        if (revision) {
            showRevision(revision.before, revision.text, revision.open);
            digestStatus.textContent = revisionStatus(revision, transcript.count);
            digestStatus.dataset.tone = revision.tone;
            status.textContent = '核对下面的大纲后，点「归位并生成条目」。';
        } else {
            status.textContent = transcript.count ? '先做第一步，把讨论里的修改落到底稿上；没改什么就直接第二步。' : '还没有讨论过要改什么，可以直接第二步。';
        }
    } else if (saved.material.trim()) {
        material.value = saved.material;
        $('[data-open]').hidden = !saved.open;
        $('[data-open-text]').textContent = saved.open;
        digestStatus.textContent = savedDigestStatus(saved, transcript.count);
        status.textContent = '核对定案资料后，点「生成条目」。';
    } else if (transcript.count <= 2 && latestReply) {
        material.value = latestReply;
        status.textContent = '已填入最近一条 AI 回复，可换成完整的定案资料。';
    } else {
        status.textContent = transcript.count ? '先做第一步整理定案，或直接把定案资料贴进来。' : '把已经定案的设定和大纲贴进来。';
    }

    let busy = false;
    let saving = false;
    let savedName = '';
    let rows = [];
    // 用现成世界书开书时的秘密拆分结果，见 renderSecrets
    let splitItems = [];
    // 拆过的条目编号（模型说不用拆的也算），一次最多拆 SECRET_BATCH 条，多的接着点；splitRemaining 是还没拆的条数
    let splitTried = new Set();
    let splitRemaining = 0;
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        onClosing: () => {
            if (saving) return false;
            if (saveTimer) void saveState();
            return true;
        },
    });

    // 整理定案和生成条目是同一个任务（生成作品世界书），模型行放在两步上面，两步共用
    const picker = buildRoutePicker(getContext, ['buildBook'], { busy: () => busy });
    $('[data-borrowed]').after(picker.root);

    function refresh() {
        picker.refresh();
        const locked = busy || Boolean(savedName);
        build.disabled = copyPrompt.disabled = reply.disabled = readReply.disabled = name.disabled = material.disabled = locked;
        for (const button of root.querySelectorAll('[data-secrets] button')) button.disabled = locked;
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
        // 秘密拆分是照着生成出来的总纲判断揭开时间的，条目重新生成就作废
        splitItems = [];
        splitTried = new Set();
        splitRemaining = 0;
        $('[data-secrets]').hidden = true;
        preview.replaceChildren();
        mapBox.hidden = true;
        mapBox.replaceChildren();
    }
    const mapBox = $('[data-map]');

    /** 每一节放到了哪里：没归位的已原样进总纲、标成不写进世界书的单独标出来，让作者看得到哪些内容去了哪 */
    function renderMap(sections, map) {
        mapBox.replaceChildren();
        mapBox.hidden = false;
        const unplaced = sections.filter(section => !map.has(section.id));
        const skipped = sections.filter(section => map.get(section.id)?.to.includes('skip'));
        const head = el('h4', '', '每一节放到了哪里');
        const note = el('p', 'novel-workflow-hint', `共 ${sections.length} 节。放进全书总纲的是原文，没有重写。`
            + `${unplaced.length ? `模型没归位的 ${unplaced.length} 节已原样放进全书总纲，不需要的话在下面的全书总纲里删掉。` : ''}`
            + `${skipped.length ? `标成「不写进世界书」的 ${skipped.length} 节没有写进任何条目，要留的话把原文补进全书总纲。` : ''}`);
        if (unplaced.length || skipped.length) note.dataset.tone = 'warn';
        const list = el('ol', 'novel-workflow-draft-sections');
        for (const section of sections) {
            const entry = map.get(section.id);
            const item = el('li', '', `${section.title} → `);
            const where = entry ? entry.to.map(key => DESTINATIONS[key]).join('、') : '模型没归位，已放进全书总纲';
            const tag = el('b', '', where);
            if (!entry || entry.to.includes('skip')) tag.dataset.tone = 'warn';
            item.append(tag);
            if (entry?.note) item.append(el('span', 'novel-workflow-hint', `　${entry.note}`));
            list.append(item);
        }
        const details = el('details');
        details.open = Boolean(unplaced.length || skipped.length);
        details.append(el('summary', '', '逐节去处'), list);
        mapBox.append(head, note, details);
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    material.addEventListener('input', () => {
        clearPreview();
        refresh();
        status.textContent = '定案资料已更新，请生成条目。';
        materialEdited = true;
        scheduleSave();
    });
    name.addEventListener('input', () => scheduleSave());
    // 手改的内容在离开输入框时就存（见 scheduleSave）
    root.addEventListener('focusout', event => {
        if (saveTimer && event.target?.matches?.('textarea, input')) void saveState();
    });

    // 弹窗里的中间结果都存进对话：第一步的结果（导入底稿的存在 draft.revised，见 draft.js；普通开书的定案资料存在 newBook），
    // 第二步生成的条目（newBook.build），以及作者在框里手改的内容。关了弹窗再打开不用重新请求。
    // 手改的：离开输入框时存，一直在一个框里打字的停手 5 秒存，关弹窗时把没存的补上；AI 步骤完成后立刻存。
    // 原来停手 0.8 秒就存，每存一次是把整个讨论对话上传一遍（saveMetadata），在小内存的云酒馆上，
    // 讨论长了、边看边改时一分钟能传几十次。浏览器崩溃最多丢最后几秒的手改，AI 的结果不受影响。
    // 什么时候作废、什么时候删见 newbook-state.js
    const SAVE_DELAY = 5000;
    let saveTimer = null;
    // 正在保存的那一次：同时最多一个在途，后来的等它存完再存（存的是那时框里最新的内容）
    let saveRunning = null;
    let materialEdited = false;
    function scheduleSave() {
        if (savedName) return;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => void saveState(), SAVE_DELAY);
    }
    /** revision：第一步落修改的结果（导入底稿）；digest：整理定案的结果（普通开书）；build：刚生成的条目；copied：复制提示词时资料的指纹 */
    async function saveState(changes = {}) {
        clearTimeout(saveTimer);
        saveTimer = null;
        while (saveRunning) await saveRunning;
        // 已经建好书：中间结果已经删了，不再写回去（等前一次存完的工夫里可能刚建好）
        if (savedName) return;
        saveRunning = writeState(changes).finally(() => {
            saveRunning = null;
        });
        await saveRunning;
    }
    async function writeState({ revision, digest: digested, build: built, copied }) {
        const context = getContext();
        try {
            assertWritingChat(chat, context);
            const volume = readVolume(context);
            const next = { ...volume };
            if (draft) {
                // 底稿已经换了或移除了：不往里写
                if (!volume.draft || volume.draft.importedAt !== draft.importedAt) return;
                const previous = readRevision(volume.draft);
                const text = material.value;
                if (revision || previous || text !== volume.draft.text) {
                    const revised = {
                        before: previous?.before ?? volume.draft.text, open: previous?.open ?? [], notes: previous?.notes ?? '', tone: previous?.tone ?? '',
                        count: previous?.count ?? 0, through: previous?.through ?? null, at: previous?.at ?? 0, edited: previous?.edited ?? false,
                        ...(materialEdited ? { edited: true } : {}), ...revision, text,
                    };
                    // 「改之前」就是底稿原文时不另存一份，见 newbook-state.js 的 packRevision
                    next.draft = { ...volume.draft, revised: packRevision(revised, volume.draft.text) };
                }
            }
            materialEdited = false;
            const previous = readNewBook(volume.newBook);
            // 条目只对生成它的那份资料有效：资料改过了就丢掉；还在的话带上作者在条目框里改过的内容
            const materialKey = sourceKey(material.value);
            let kept = built ?? previous.build;
            if (kept && kept.sourceHash !== materialKey) kept = null;
            if (kept && !built && rows.length) kept = { ...kept, specs: currentSpecs() };
            const state = {
                split: splitTried.size && kept ? { sourceHash: materialKey, items: splitItems, tried: [...splitTried], remaining: splitRemaining } : null,
                name: name.value.trim(),
                material: draft ? '' : material.value,
                open: draft ? '' : digested?.open ?? previous.open,
                count: draft ? 0 : digested?.count ?? previous.count,
                build: kept,
                copied: copied ?? previous.copied,
            };
            const empty = !state.name && !state.material.trim() && !state.build;
            next.newBook = empty ? null : state;
            await writeVolume(context, next);
        } catch (error) {
            console.warn('[novel-writing-workflow] 保存新建世界书的中间结果失败', error);
        }
    }
    function currentSpecs() {
        return rows.map(({ spec, field }) => ({ ...spec, content: field.value }));
    }

    digest.addEventListener('click', async () => {
        if (draft) {
            await reviseDraft();
            return;
        }
        busy = true;
        refresh();
        const context = getContext();
        digestStatus.textContent = `正在用${routeLabel(context, 'buildBook')}通读讨论…`;
        digestRaw.clear();
        try {
            assertWritingChat(chat, context);
            await refreshAttachments(context);
            const result = await runTask(context, 'buildBook', { promptId: 'digest',
                system: borrowed ? `${DIGEST_INSTRUCTIONS}\n${BORROW_DIGEST_NOTE}` : fromBook ? `${DIGEST_INSTRUCTIONS}\n${WB_DIGEST_NOTE}` : DIGEST_INSTRUCTIONS,
                user: JSON.stringify({ 书名: name.value.trim() || '（未定）', 讨论记录: transcriptOf(context).text }),
                format: '先写一行「【定案】」，下面是分节整理的定案内容；再写一行「【未定】」，下面每条一行。',
                markers: ['【定案】', '【未定】'],
                onRaw: digestRaw.capture(),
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
            await saveState({ digest: { open, count: countOf(getContext()) } });
        } catch (error) {
            digestStatus.textContent = digestRaw.hint(error.message || '整理失败，请重试。');
        } finally {
            busy = false;
            refresh();
        }
    });

    /** 没定论的事项和「和改之前对比」 */
    function showRevision(before, after, open) {
        $('[data-open]').hidden = !open.length;
        $('[data-open-text]').textContent = open.join('\n');
        const diffText = $('[data-draft-diff-text]');
        diffText.replaceChildren();
        for (const part of diffSentences(before, after)) {
            diffText.append(part.type === 'same' ? document.createTextNode(part.text) : el(part.type === 'added' ? 'ins' : 'del', '', part.text));
        }
        $('[data-draft-diff]').hidden = before === after;
    }

    /** 整理前再取一次附件：弹窗开着时可能刚上传过，或者上次没读到的这次能读到了 */
    async function refreshAttachments(context) {
        attached = await loadAttachments(context);
        showAttach();
    }

    /** 导入底稿的第一步：模型只给改了的节，插件合并，没提到的节逐字保留 */
    async function reviseDraft() {
        busy = true;
        refresh();
        const context = getContext();
        digestStatus.textContent = `正在用${routeLabel(context, 'buildBook')}把讨论里的修改落到底稿上…`;
        digestRaw.clear();
        try {
            assertWritingChat(chat, context);
            await refreshAttachments(context);
            const before = material.value;
            const { sections } = splitDraft(before);
            // 落过一次的：之前的讨论已经在底稿里了，只作参考，见 draft.js 的 reviseRange
            const through = context.chat.length;
            const { from, earlier } = reviseRange(readRevision(readVolume(context).draft), through);
            const current = transcriptOf(context, { from });
            if (earlier && !current.count) throw new Error('上次落修改之后讨论里还没有新消息，底稿已经是最新的。有新的修改先在对话里说，再点这里。');
            // 改写原作的底稿：原作那几节不用改写，见 adapt.js
            const revise = draft.adapt ? `${DRAFT_REVISE_INSTRUCTIONS}\n${ADAPT_REVISE_NOTE}` : DRAFT_REVISE_INSTRUCTIONS;
            const result = await runTask(context, 'buildBook', { promptId: 'digest',
                system: earlier ? `${revise}\n${DRAFT_REVISE_AGAIN_NOTE}` : revise,
                user: JSON.stringify(earlier
                    ? { 底稿: draftForModel(sections), 早先的讨论: transcriptOf(context, { to: from }).text, 讨论记录: current.text }
                    : { 底稿: draftForModel(sections), 讨论记录: current.text }),
                json: true,
                format: '只输出一个 JSON 对象：{"changes":[…],"added":[…],"removed":[…],"open":[…]}，不要任何其他文字。',
                onRaw: digestRaw.capture(),
            });
            assertWritingChat(chat, getContext());
            const data = readJson(result);
            const merged = mergeDraft(sections, data);
            const open = (Array.isArray(data.open) ? data.open : []).map(item => String(item ?? '').trim()).filter(Boolean);
            material.value = joinDraft(merged.sections);
            clearPreview();
            const summary = revisionSummary(merged, open.length);
            // 对比的「改之前」接着上次的：连着落了几次修改，对比的还是导入的原稿
            const original = readRevision(readVolume(getContext()).draft)?.before ?? before;
            showRevision(original, material.value, open);
            digestStatus.textContent = summary.notes;
            digestStatus.dataset.tone = summary.tone;
            status.textContent = '核对下面的大纲后，点「归位并生成条目」。';
            await saveState({ revision: {
                before: original, open, notes: summary.notes, tone: summary.tone,
                count: countOf(getContext()), through, at: Date.now(), edited: false,
            } });
        } catch (error) {
            digestStatus.textContent = digestRaw.hint(error.message || '修改失败，请重试。');
        } finally {
            busy = false;
            refresh();
        }
    }

    // 第二步拆成「拼请求」和「读回复」两半：弹窗自己发请求、作者拿到别的对话里生成再贴回来，用的是同一份提示词和同一个解析
    /** 导入底稿：模型给每节的去处和要重新组织的部分，总纲用原文拼 */
    function draftRequest(requestedName, source) {
        const adapt = Boolean(draft.adapt);
        return {
            system: adapt ? `${DRAFT_BUILD_INSTRUCTIONS}\n${ADAPT_BUILD_NOTE}` : DRAFT_BUILD_INSTRUCTIONS,
            user: JSON.stringify({ 书名: requestedName, 大纲: draftForModel(splitDraft(source).sections) }),
            format: `只输出一个 JSON 对象：{"map":[…],"settings":{…},"foundation":"","lore":[…],"threads":[…],"secrets":[…]${adapt ? ',"keep":null' : ''}}，不要任何其他文字。`,
        };
    }
    function readDraftReply(generated, source) {
        const { sections } = splitDraft(source);
        const data = readJson(generated);
        const map = parseDraftMap(data.map, sections);
        const outline = assembleOutline(sections, map, data.secrets);
        const specs = proposedEntries(JSON.stringify({
            settings: data.settings,
            foundation: typeof data.foundation === 'string' ? data.foundation : '',
            lore: Array.isArray(data.lore) ? data.lore : [],
            outline,
            threads: data.threads,
        }));
        const skipped = specs.skipped ?? 0;
        // 改写原作、讨论里定了保留原作前面一段：建前情提要和剧情状态，建书后「开第一卷」从保留部分之后接着写（见 adapt.js）
        const keep = draft.adapt ? parseAdaptKeep(data.keep) : null;
        if (keep) {
            specs.push(
                { title: RECAP_TITLE, content: keep.recap, keys: [], constant: true },
                { title: STATE_TITLE, content: keep.state ? `${STATE_TITLE}｜截至原作${keep.through}\n${keep.state}` : '', keys: [], constant: true },
            );
        }
        return { specs, skipped, dropped: 0, keep, sections, map };
    }
    // 导入底稿时的逐节去处，跟条目一起存，重开弹窗时还能看到每一节放到了哪里
    let lastMap = null;
    // 改写原作：讨论里定的「原作保留到哪一章」，跟条目一起存；null = 从头改写
    let lastKeep = null;

    /** 普通开书、借设定、用现成世界书 */
    async function materialRequest(requestedName, source) {
        return {
            system: borrowed ? `${BUILD_BOOK_INSTRUCTIONS}\n${BORROW_BUILD_NOTE}` : fromBook ? `${BUILD_BOOK_INSTRUCTIONS}\n${WB_BUILD_NOTE}` : BUILD_BOOK_INSTRUCTIONS,
            user: JSON.stringify(fromBook ? { 书名: requestedName, 定案资料: source, 已有条目: await existingTitles() } : { 书名: requestedName, 定案资料: source }),
            format: '只输出一个 JSON 对象：{"settings":{"focus":"","pace":"","structure":"","plan":"","write":""},"foundation":"","lore":[{"title":"","keywords":[""],"content":""}],"outline":"","threads":[{"name":"","type":"","people":"","arc":"","status":""}]}，不要任何其他文字。',
        };
    }
    async function readMaterialReply(generated) {
        const proposed = proposedEntries(generated);
        const { kept: specs, dropped } = fromBook ? supplementSpecs(proposed, await existingTitles()) : { kept: proposed, dropped: 0 };
        // 借设定时勾了「带上原作文风」：和续写一样加一条常驻的文风样本，清空就跳过
        if (borrowed?.styleSample) {
            specs.push({ title: STYLE_TITLE, keys: [], constant: true, content: `文风要点：${borrowed.style || '（模型没给，可自己补）'}\n\n原文节选（只用来模仿语感和节奏，不要照抄情节）：\n${borrowed.styleSample}` });
        }
        // 跳过的坏条目要让作者知道，不然少了人物也看不出来
        return { specs, skipped: proposed.skipped ?? 0, dropped, keep: null, sections: null, map: null };
    }

    const buildRequest = (requestedName, source) => (draft ? draftRequest(requestedName, source) : materialRequest(requestedName, source));
    const readBuildReply = (generated, source) => (draft ? readDraftReply(generated, source) : readMaterialReply(generated));

    /** 把读出来的条目放进弹窗并存进对话。note：接在「已生成 N 条」后面的提醒 */
    async function showBuilt({ specs, skipped, dropped, keep, sections, map }, source, note = '') {
        clearPreview();
        lastKeep = keep;
        lastMap = map ? [...map.entries()] : null;
        if (map) renderMap(sections, map);
        renderRows(specs);
        renderSecrets();
        status.textContent = `已生成 ${rows.length} 条。可修改正文，清空某条可以跳过它。${note}${dropped ? `模型重写了 ${dropped} 条原书已有的条目，没有采用（原书条目原样复制）。` : ''}${skipped ? `有 ${skipped} 条人物或设定缺标题或正文，已跳过，需要的话重新生成或在世界书里补。` : ''}`;
        await saveState({ build: { sourceHash: sourceKey(source), specs: currentSpecs(), map: lastMap, keep: lastKeep, at: Date.now() } });
    }

    /** 书名和资料都填了才能往下走；没填时在 line 里提示 */
    function buildInput(line) {
        const requestedName = name.value.trim();
        const source = material.value.trim();
        if (requestedName && source) return { requestedName, source };
        line.textContent = `请填写书名和${draft ? '大纲' : '定案资料'}。`;
        return null;
    }

    build.addEventListener('click', async () => {
        const input = buildInput(status);
        if (!input) return;
        const { requestedName, source } = input;
        clearPreview();
        bookRaw.clear();
        manualStatus.textContent = '';
        busy = true;
        refresh();
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            status.textContent = `正在用${routeLabel(context, 'buildBook')}${draft ? '按节归位、生成条目' : '根据定案资料生成世界书条目'}…`;
            const generated = await runTask(context, 'buildBook', { ...await buildRequest(requestedName, source), json: true, onRaw: bookRaw.capture() });
            assertWritingChat(chat, getContext());
            await showBuilt(await readBuildReply(generated, source), source);
        } catch (error) {
            status.textContent = bookRaw.hint(error.message || '世界书生成失败，请重试。');
        } finally {
            busy = false;
            refresh();
        }
    });

    copyPrompt.addEventListener('click', async () => {
        manual.open = true;
        const input = buildInput(manualStatus);
        if (!input) return;
        busy = true;
        refresh();
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            const text = taskPromptText(context, 'buildBook', await buildRequest(input.requestedName, input.source));
            const copied = await copyFrom($('[data-prompt]'), text);
            // 接下来要关掉弹窗去别的对话：书名、资料和「复制的是哪一份」都得先存下
            await saveState({ copied: sourceKey(input.source) });
            manualStatus.textContent = copied
                ? `已复制（约 ${charCount(text)} 字）。关掉弹窗，新开一个对话贴进去发送。`
                : '浏览器不允许直接复制，已选中上面的文字，请手动复制。';
        } catch (error) {
            manualStatus.textContent = error.message || '复制失败，请重试。';
        } finally {
            busy = false;
            refresh();
        }
    });

    readReply.addEventListener('click', async () => {
        const input = buildInput(manualStatus);
        if (!input) return;
        if (!reply.value.trim()) {
            manualStatus.textContent = '先把模型的回复贴到上面。';
            return;
        }
        busy = true;
        refresh();
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            const { error: mismatch, note } = pastedMismatch(readNewBook(readVolume(context).newBook).copied, input.source, { draft: Boolean(draft) });
            if (mismatch) throw new Error(mismatch);
            // 先读通了再换掉下面的条目：贴错了东西，之前生成好的还在
            const built = await readBuildReply(filterOutput(context, reply.value, { json: true }), input.source);
            bookRaw.clear();
            await showBuilt(built, input.source, note);
            reply.value = '';
            manualStatus.textContent = '已读取，条目在下面。';
        } catch (error) {
            // 弹窗里的最大长度管不到别的对话，不能照搬那句「点开模型一行调大」
            manualStatus.textContent = error?.truncated
                ? '贴进来的回复不完整，写到一半就停了。先确认整条都复制到了；确实没写完的话，把酒馆的「最大回复长度」调大再生成一次。'
                : error.message || '读取失败，请检查贴进来的内容。';
        } finally {
            busy = false;
            refresh();
        }
    });

    /** 复制到剪贴板，成功返回 true。云酒馆走 http 时没有 navigator.clipboard，退回选中复制；都不行就把文字留在框里让作者自己复制 */
    async function copyFrom(area, text) {
        area.hidden = true;
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            area.value = text;
            area.hidden = false;
            area.focus();
            area.select();
            const done = document.execCommand?.('copy') === true;
            if (done) area.hidden = true;
            return done;
        }
    }

    // ───── 用现成世界书开书：只补缺的、秘密拆分 ─────
    let sourceData = null;
    async function loadSource() {
        if (sourceData) return sourceData;
        // 酒馆读不存在的世界书不报错，给一本空书：不拦的话会建出一本一条原书设定都没有的书
        const read = await readSourceBook(getContext(), fromBook.source);
        if (read.problem) {
            const { text, fix } = sourceBookProblem(fromBook.source, read.problem, read.error);
            throw new Error(`${text}。${fix}。`);
        }
        sourceData = read.data;
        return sourceData;
    }
    /** 按体检结果复制出来的副本（{{user}} 已换成主角名）；建书时在它上面加生成的条目 */
    async function sourceCopy() {
        return buildCopy(await loadSource(), fromBook.plan, {
            protagonist: fromBook.protagonist, removedKeys: fromBook.removedKeys, sourceName: fromBook.source, titles: fromBook.titles,
        });
    }
    async function existingTitles() {
        const copy = await sourceCopy();
        return Object.values(copy.entries).filter(entry => !entry.disable).map(entry => String(entry.comment ?? '').trim()).filter(Boolean);
    }
    /**
     * 模型照规则不该写已有的条目，写了也丢掉：原书条目原样复制，重写一遍会覆盖原书作者的设定。
     * 体检时整理的写作要求、节奏并进本书设置（讨论里另定了的以讨论为准）。返回 { kept, dropped }。
     */
    function supplementSpecs(specs, existing) {
        const titles = new Set(existing);
        const kept = specs.filter(spec => spec.disable || spec.constant || spec.keys.includes(OUTLINE_KEY) || !titles.has(spec.title));
        const dropped = specs.length - kept.length;
        const rules = kept.find(spec => spec.title === BOOK_RULES_TITLE);
        if (fromBook.style || fromBook.voice || fromBook.pace) {
            const value = mergeMigrated(rules ? parseRules(rules.content) : parseRules(''), fromBook);
            if (rules) rules.content = formatRules(value);
            else kept.push({ title: BOOK_RULES_TITLE, content: formatRules(value), keys: [], constant: false, disable: true });
        }
        return { kept, dropped };
    }

    const secretsBox = $('[data-secrets]');
    function renderSecrets() {
        secretsBox.replaceChildren();
        secretsBox.hidden = !fromBook || !rows.length;
        if (secretsBox.hidden) return;
        secretsBox.append(el('h4', '', '原书条目里的秘密'));
        secretsBox.append(el('p', 'novel-workflow-hint', '原书条目里写了隐藏真相（隐情、真实身份……）的，人物一出场整条就发给模型，容易被提前写出来。'
            + '拆分后条目里只留表面设定，真相写进全书总纲的信息差，标明什么时候揭开。按上面的全书总纲判断揭开时间，所以先核对好总纲再拆。'));
        const row = el('div', 'novel-workflow-actions');
        const run = el('button', 'menu_button', !splitTried.size ? '拆分秘密' : splitRemaining ? `接着拆剩下的 ${splitRemaining} 条` : '重新拆分');
        run.type = 'button';
        // 生成条目时就画出来了，那时还在忙；按钮的可用状态交给 refresh 管
        const runStatus = el('span', 'novel-workflow-hint');
        row.append(run, runStatus);
        secretsBox.append(row);
        secretsRaw.place(runStatus);
        run.addEventListener('click', () => void splitSecrets(runStatus));
        for (const item of splitItems) {
            const box = el('div', 'novel-workflow-change');
            const head = el('label', 'novel-workflow-change-head');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = item.accepted !== false;
            check.addEventListener('change', () => {
                item.accepted = check.checked;
                scheduleSave();
            });
            head.append(check, el('b', '', item.title), el('span', 'novel-workflow-hint', `拆出 ${item.secrets.length} 条：${item.secrets.map(secret => `${secret.text}（${/读者/.test(secret.kind) ? '读者未知' : '角色未知'}${secret.reveal ? `，${secret.reveal}揭开` : ''}）`).join('；')}`));
            const details = el('details');
            details.append(el('summary', '', item.shrunk ? '改写后比原来短了一半以上，可能被压缩了，请核对' : '条目改写前后对比'));
            const diff = el('pre', 'novel-workflow-diff');
            for (const part of diffSentences(item.before, item.surface)) {
                diff.append(part.type === 'same' ? document.createTextNode(part.text) : el(part.type === 'added' ? 'ins' : 'del', '', part.text));
            }
            details.append(diff);
            if (item.shrunk) details.querySelector('summary').dataset.tone = 'warn';
            box.append(head, details);
            secretsBox.append(box);
        }
    }

    async function splitSecrets(runStatus) {
        if (busy) return;
        busy = true;
        refresh();
        const context = getContext();
        try {
            assertWritingChat(chat, context);
            const copy = await sourceCopy();
            const all = secretCandidates(Object.values(copy.entries));
            if (!all.length) {
                runStatus.textContent = '原书条目里没找到写了隐藏真相的。';
                return;
            }
            // 全都拆过了再点就是重新拆
            if (all.every(entry => splitTried.has(entry.uid))) {
                splitItems = [];
                splitTried = new Set();
            }
            const candidates = all.filter(entry => !splitTried.has(entry.uid)).slice(0, SECRET_BATCH);
            runStatus.textContent = `正在用${routeLabel(context, 'buildBook')}拆分 ${candidates.length} 条…`;
            secretsRaw.clear();
            const outline = rows.find(item => item.spec.keys.includes(OUTLINE_KEY))?.field.value ?? '';
            const response = await runTask(context, 'buildBook', {
                // 单独的提示词编号：作者给「生成条目」加的附加要求不该带到这一步
                promptId: 'wbSecrets',
                system: SECRET_SPLIT_INSTRUCTIONS,
                user: JSON.stringify({ 全书总纲: outline, 条目: candidates.map(entry => ({ title: entry.comment, content: entry.content })) }),
                json: true,
                format: '只输出一个 JSON 对象：{"items":[…]}，不要任何其他文字。',
                onRaw: secretsRaw.capture(),
            });
            assertWritingChat(chat, getContext());
            const fresh = parseSecretSplit(response, candidates).map(item => ({ ...item, accepted: !item.shrunk }));
            splitItems = [...splitItems.filter(item => !fresh.some(other => other.uid === item.uid)), ...fresh];
            for (const entry of candidates) splitTried.add(entry.uid);
            splitRemaining = all.filter(entry => !splitTried.has(entry.uid)).length;
            busy = false;
            renderSecrets();
            secretsBox.querySelector('.novel-workflow-actions .novel-workflow-hint').textContent = `${fresh.length
                ? `这次拆了 ${fresh.length} 条，勾上的建书时生效；短了一半以上的默认不勾。`
                : '模型认为这几条里的内容不需要隐藏，没有拆。'}${splitRemaining ? `还有 ${splitRemaining} 条带隐藏真相的没拆，再点一次接着拆。` : ''}`;
            await saveState();
        } catch (error) {
            runStatus.textContent = secretsRaw.hint(error.message || '拆分失败，请重试。');
        } finally {
            busy = false;
            refresh();
        }
    }

    function renderRows(specs) {
        rows = specs.map(spec => {
            const label = document.createElement('label');
            label.textContent = `${spec.title}｜${spec.constant ? '常驻' : spec.disable ? DISABLED_NOTES[spec.title] ?? '插件自己取用' : spec.keys.join('、')}`;
            const field = document.createElement('textarea');
            field.className = 'text_pole';
            // 导入的底稿拼出来的总纲很长，给大一点的框
            field.rows = spec.title === STYLE_TITLE || spec.disable ? 6 : draft && spec.keys.includes(OUTLINE_KEY) ? 12 : 3;
            field.value = spec.content;
            field.addEventListener('input', () => {
                refresh();
                scheduleSave();
            });
            label.append(field);
            preview.append(label);
            return { spec, field };
        });
    }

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
                let entries = rows.map(({ spec, field }) => ({ ...spec, content: field.value.trim() })).filter(entry => entry.content);
                let base = null;
                if (fromBook) {
                    // 原书按体检结果复制成底子；勾上的秘密拆分：条目换成表面设定，真相并进总纲的信息差
                    base = await sourceCopy();
                    const { applied, stale } = applySecretSplits(base, splitItems);
                    // 对不上的不套也不建书：真相该拆没拆就建出来，作者多半察觉不到；先拦下来让他重新拆
                    if (stale.length) {
                        throw new Error(`「${stale.map(item => item.title).join('」「')}」的正文和做秘密拆分时不一样了（重新体检过或原书改过），拆分结果没法套上。请对这几条重新拆一次，或者取消勾选后再创建。`);
                    }
                    const block = secretsBlock(applied.flatMap(item => item.secrets));
                    if (block) entries = entries.map(entry => (entry.keys.includes(OUTLINE_KEY) ? { ...entry, content: insertSecrets(entry.content, block) } : entry));
                }
                savedName = await createNovelBook(getContext, chat, requestedName, entries, { base });
            }
            // 标记这是讨论对话：面板的下一步会变成「开第一卷」，而不是在讨论对话里直接排纲。
            // 弹窗的中间结果一起删掉：内容都进了世界书，绑定后这个弹窗也打不开了。导入的原稿留着（draft.text），只删改后的那份。
            // 卷数据和绑书一起写、只存一次（见 bindBook 的 extra）：讨论对话常有几百 KB 到几 MB，以前绑书、写卷数据、改名前各传一遍
            clearTimeout(saveTimer);
            saveTimer = null;
            const done = readVolume(getContext());
            const { revised: _revised, ...original } = done.draft ?? {};
            // 改写原作保留了前面一段：记成续写的接续点，「下一步」变成从保留部分之后开第一卷（openVolumeChat 按 continuation 编卷号章号）。
            // 卷号从 1 起：改写部分的分卷在讨论里从第一卷编（规划提示词里写明了）
            const keep = draft?.adapt && lastKeep ? {
                continuation: {
                    kind: 'adapt', title: draft.adapt.title || draft.title || '', lastVolume: 0, lastChapter: lastKeep.chapter,
                    lastChapterTitle: lastKeep.through, ending: '', planned: true,
                },
            } : {};
            await bindBook(getContext, chat, savedName, { [VOLUME_KEY]: { ...done, role: 'discussion', newBook: null, fromBook: null, draft: done.draft ? original : null, ...keep } });
            const renameNote = await nameCurrentChat(getContext, { book: savedName, kind: 'discussion' }, { saved: true });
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

    // 上次生成过条目、资料没改过：直接恢复，不用重新请求
    const restored = buildFor(saved, material.value);
    if (restored) {
        renderRows(restored.specs);
        // 存的只有资料指纹；buildFor 已经核对过框里的资料和生成时的一样（trim 后），按框里的切节结果相同
        if (draft && restored.map) renderMap(splitDraft(material.value.trim()).sections, new Map(restored.map));
        lastMap = restored.map;
        lastKeep = restored.keep ?? null;
        if (fromBook && saved.split?.sourceHash === restored.sourceHash) {
            splitItems = saved.split.items;
            splitTried = new Set(saved.split.tried);
            splitRemaining = saved.split.remaining;
        }
        renderSecrets();
        status.textContent = `已恢复上次生成的 ${rows.length} 条（改过的内容也在）。核对后点「创建并绑定」；资料改了的话重新生成。`;
    } else if (saved.build) {
        status.textContent = '上次生成的条目是按改之前的资料生成的，已作废，请重新生成。';
    }

    // 复制过提示词、还没有条目：多半是从别的对话生成完回来贴的，直接把贴的地方展开
    if (!rows.length && saved.copied) {
        manual.open = true;
        manualStatus.textContent = '上次复制过提示词，生成好了就把回复贴到上面。';
    }

    refresh();
    await popup.show();
}
