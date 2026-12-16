// 原作加料弹窗：导入原作 → 找位置（自己在正文里点、按词扫描，或短篇整本）→ 逐处生成、勾选 → 导出加料版 txt。
// 不碰对话和世界书：原文和进度只存在浏览器里（酒馆自带的 localforage），结果只导出成文件。
// 纯逻辑在 spice.js（扫描、补丁、合成）、spice-pick.js（看正文、搜索、作者点中位置后只写正文）、
// spice-batch.js（成批）和 spice-group.js（暗线：一组按顺序推进的改动）。
import { decode, hashText, isBlockedError, isGenericError } from './chunking.js';
import { keepAliveState, startKeepAlive, stopKeepAlive } from './keepalive.js';
import { captureToasts } from './autopilot.js';
import { ABORT_NAME, findProfile, runTask } from './llm.js';
import { buildRoutePicker } from './route-picker.js';
import { getRoute, getSettings } from './settings.js';
import {
    DEFAULT_SCENE_WORDS, DEFAULT_SKIP_WORDS, DEFAULT_STRONG_WORDS, MAX_REGION, SPICE_FORMAT, SPICE_LEAD, SPICE_REMINDER, SPOT_INSTRUCTIONS,
    applyEdits, bookSections, changeList, continueRequest, jobEdits, logFor, parsePatches, regionFor, resolvePatches, resumeMode,
    scanCandidates, sectionAt, spicedFileName, splitWords, spotRequest, wholeInstructions, wholeLimit, wholeRequest,
} from './spice.js';
import {
    AT_FORMAT, AT_INSTRUCTIONS, AT_LEAD, AT_MARKERS, AT_REMINDER, DEFAULT_TARGET, FIX_FORMAT, FIX_INSTRUCTIONS, FIX_LEAD, FIX_REMINDER, RANGE_MAX,
    addVersion, atRequest, buildParagraphs, changesDoc, deleteResult, draftOf, fixSpot, growWindow, paraAt, paraText, parseProse, percentAt,
    pickStyle, pickedSpot, posAtPercent, proseResult, scanNote, searchBook, versionResult, windowAround,
} from './spice-pick.js';
import {
    MARK_OPEN, QUOTA_STRIKES, STOP_AFTER, TRIAGE_FORMAT, TRIAGE_INSTRUCTIONS, TRIAGE_LEAD, TRIAGE_REMINDER, betterResult, countsAsFailure, failureKind,
    mapPercent, markEdits, parseTriage, resultTrouble, retryNudge, scanSpot, triageBatches, triageRequest,
} from './spice-batch.js';
import {
    PROBE_INSTRUCTIONS, PROBE_LEAD, PROBE_REMINDER, ROUTE_WORDS_INSTRUCTIONS, parseRouteWords, probeRequest, routeAdvice, wordCounts,
} from './spice-route.js';
import {
    DEFAULT_STEPS, PLAN_FORMAT, PLAN_INSTRUCTIONS, PLAN_LEAD, PLAN_MARKERS, PLAN_REMINDER, groupBlock, groupGate, groupMembers, groupSpot, groupStale,
    meetings, parsePlan, planRequest, sampleMeetings,
} from './spice-group.js';

const JOB_VERSION = 1;
// 回复被最大长度截断时最多接着要几次：逐处的一般一次写得完，改走向要重写后半本，多给几次
const MORE_SPOT = 1;
const MORE_WHOLE = 4;
// 「先试写几处」：成批跑之前先看看这个模型和预设写出来什么样、会不会被拦
const TRY_COUNT = 3;

const wan = n => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n));

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

let storeInstance = null;
function store() {
    const lf = globalThis.SillyTavern?.libs?.localforage ?? globalThis.localforage;
    storeInstance ??= lf.createInstance({ name: 'novel_writing_workflow' });
    return storeInstance;
}
const jobKey = hash => `sj:${hash}`;
const textKey = hash => `st:${hash}`;

async function savedJobs() {
    const jobs = [];
    for (const key of await store().keys()) {
        if (!key.startsWith('sj:')) continue;
        const job = await store().getItem(key);
        if (job?.v === JOB_VERSION) jobs.push(job);
    }
    return jobs.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function download(name, content) {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = el('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 加料这一步用的模型记过的单次上限（续写补档被接口拒过时记下的），短篇能不能整本发看它。 */
function spiceCap(context) {
    const { profileId } = getRoute(context, 'spice');
    let model;
    if (profileId) model = findProfile(context, profileId)?.model || `配置 ${profileId}`;
    else {
        try {
            model = context.getChatCompletionModel?.() || '当前连接';
        } catch {
            model = '当前连接';
        }
    }
    return getSettings(context).caps?.[model]?.cap ?? 0;
}

function emptyJob(hash, title, charset, chars) {
    return {
        v: JOB_VERSION, hash, title, charset, chars,
        names: '', want: '', sceneWords: DEFAULT_SCENE_WORDS.join(' '), skipWords: DEFAULT_SKIP_WORDS.join(' '), strongWords: DEFAULT_STRONG_WORDS.join(' '),
        mode: 'spots', spots: [], whole: { want: '', reroute: false, status: 'idle', note: '', result: null },
        updatedAt: Date.now(),
    };
}

/**
 * onFork({ title, text, charset })：要改后面的走向时，关掉这里、打开续写弹窗的「从中间改走向」（已经选好用途、带上这本书）。
 * 由 index.js 传进来：这边不直接引 continuation.js，两个弹窗都是模态的，要先关一个再开另一个。
 */
export async function showSpiceDialog({ getContext, notice, onFork = null }) {
    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>改编原作</h3>
        <p class="novel-workflow-hint">改写完的书：补一处、成批补一类略写的场面、加一条暗线，原文其余部分一字不动，导出成「加料版」txt；几百万字的书也不用整本补档。要改结局、改后面的走向，会转到「从中间改走向」。原文和进度只存在这个浏览器里。</p>
        <div data-resume></div>
        <div class="novel-workflow-section">
            <h4>第一步：导入原作</h4>
            <label>书名<input data-title class="text_pole"></label>
            <div class="novel-workflow-route-row">原作 txt<button data-pick-file type="button" class="menu_button">选择 txt 文件…</button><input data-file type="file" accept=".txt,text/plain" hidden></div>
            <span data-info class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-section novel-workflow-route" data-route-box hidden>
            <h4>想怎么改</h4>
            <textarea data-route-want class="text_pole" rows="2" placeholder="一句话说想改什么。例：洞房那一晚写细一点；书里一笔带过的打斗都写出来；让赵虎最后没死"></textarea>
            <div class="novel-workflow-find">
                <input data-route-query class="text_pole novel-workflow-grow" placeholder="要搜的词（可不填：由模型从上面那句话里挑）">
                <button data-route-find type="button" class="menu_button novel-workflow-primary" title="在书里找这几个词出现的地方，再告诉你用哪种做法。没填词时先让模型挑（一次很短的请求，用第二步选的模型）">帮我找</button>
            </div>
            <span data-route-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            <div data-route-advice class="novel-workflow-route-result" hidden></div>
            <div class="novel-workflow-route-ways">
                <span class="novel-workflow-hint">知道怎么做的，直接选：</span>
                <button data-go-one type="button" class="menu_button" title="到第三步自己翻正文、搜词，点中一段写">补 / 改一处</button>
                <button data-go-scan type="button" class="menu_button" title="按词扫描全书，把一笔带过的同一类场面成批补上">成批补一类场面</button>
                <button data-go-group type="button" class="menu_button" title="在几处空档里插入一串按顺序推进的戏">加一条暗线</button>
                <button data-go-fork type="button" class="menu_button" title="从某处起后面重新写：转到「续写已有小说」的「从中间改走向」">改走向、改结局</button>
            </div>
            <div class="novel-workflow-find">
                <span class="novel-workflow-hint novel-workflow-grow">不确定这个模型会不会拦？</span>
                <button data-probe type="button" class="menu_button" title="用第二步选的模型和预设，按上面那句话试写两百字：先看会不会被拦，不进队列、不存">试写两百字</button>
            </div>
            <span data-probe-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            <pre data-probe-out class="novel-workflow-diff" hidden></pre>
        </div>
        <div class="novel-workflow-section" data-need-book hidden>
            <h4>第二步：要求</h4>
            <div data-picker></div>
            <label>全书通用的要求 <span class="novel-workflow-hint">每一处都会带上；各处还能单独补充</span>
                <textarea data-want class="text_pole" rows="3" placeholder="例：把一笔带过的洞房完整写出来，写细，文风贴原文；两人的性格和称呼照原文。"></textarea></label>
            <label>涉及的人物 <span class="novel-workflow-hint">名字用空格分开（写全名，别名也可以加）。插件在前文里按名字找这几个人的原文段落一起发出去，模型才知道两人是什么关系；不填就只发本章前后</span>
                <input data-names class="text_pole" placeholder="例：林风 苏晴"></label>
            <div class="novel-workflow-route-row">方式：
                <label><input type="radio" name="nws-mode" value="spots" checked> 逐处加料（长短都行）</label>
                <label><input type="radio" name="nws-mode" value="whole"> 短篇整本</label>
            </div>
            <span data-whole-hint class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-section" data-spots-box hidden>
            <h4>第三步：找位置</h4>
            <p class="novel-workflow-hint">自己找：在下面把正文翻到要加的地方，点中一段，就在这一段后面写。位置由你点，模型只管写正文。不知道在哪：搜一个词、两个人名（空格分开，找两人都在场的地方）、章号或章名，也可以粘贴一句原文；或者照阅读器里的进度百分比跳过去。</p>
            <div class="novel-workflow-find">
                <input data-find class="text_pole novel-workflow-grow" placeholder="搜：洞房　／　林风 苏晴　／　120　／　一句原文">
                <button data-find-run type="button" class="menu_button">找</button>
            </div>
            <div class="novel-workflow-find">
                <label>跳到全书 <input data-percent class="text_pole novel-workflow-narrow" type="number" min="0" max="100" step="0.1" placeholder="43.5"> %</label>
                <button data-jump type="button" class="menu_button">跳过去</button>
                <button data-read-start type="button" class="menu_button">从头看</button>
                <button data-read-last type="button" class="menu_button" hidden></button>
            </div>
            <span data-find-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            <div data-find-list class="novel-workflow-lookup-list novel-workflow-hits" hidden></div>
            <div data-reader-box class="novel-workflow-reader-box" hidden>
                <div class="novel-workflow-actions">
                    <b data-reader-where></b>
                    <button data-reader-close type="button" class="menu_button">收起正文</button>
                </div>
                <div data-reader class="novel-workflow-reader">
                    <button data-reader-prev type="button" class="menu_button">↑ 往前翻</button>
                    <div data-paras></div>
                    <button data-reader-next type="button" class="menu_button">往后翻 ↓</button>
                </div>
                <div data-pick class="novel-workflow-pick" hidden>
                    <div data-pick-where></div>
                    <label><span data-pick-label>在这一段后面写什么</span> <span class="novel-workflow-hint">和上面的通用要求一起发出去，可不填</span>
                        <textarea data-pick-want class="text_pole" rows="2" placeholder="例：把两人这一晚完整写出来；或者：这里加一场和守卫的打斗，主角险胜。"></textarea></label>
                    <div class="novel-workflow-find">
                        <label>大约 <input data-pick-target class="text_pole novel-workflow-narrow" type="number" min="0" step="100"> 字</label>
                        <label><input data-pick-replace type="checkbox"> <span data-pick-replace-label>不接在后面，而是把这一段重写</span></label>
                    </div>
                    <div class="novel-workflow-actions">
                        <button data-pick-run type="button" class="menu_button">写这一处</button>
                        <button data-pick-add type="button" class="menu_button">先加进队列</button>
                        <button data-pick-more type="button" class="menu_button" title="点了之后再点正文里的另一段，两段之间的都选上。用来重写或删掉连着的几段">连着选几段…</button>
                        <button data-pick-delete type="button" class="menu_button" title="把选中的从原文里删掉，不用请求模型。和别的改动一样可以取消勾选、移出队列">删掉选中的</button>
                    </div>
                    <span data-pick-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
                </div>
            </div>
            <details data-scan-box>
                <summary>或者：按词扫描全书，把一类一笔带过的地方都找出来</summary>
                <p class="novel-workflow-hint">原文写到一场戏，常常一句话就跳过去了（「一夜无话」「一番苦战之后」）。这里在本地按词找，不花钱。找到的每一处，位置由插件按那句话定好（列表里写着换掉哪一句、或者接在哪一句后面），模型只写正文；位置不对的点「到正文里点」自己定。</p>
                <label>一笔带过的说法 <span class="novel-workflow-hint">单独出现就算一处。* 代表几个字：「一番*之后」能对上「一番苦战之后」</span><input data-strong class="text_pole"></label>
                <label>场面词 <span class="novel-workflow-hint">这类场面本身。只想找上面那些说法的话，这一栏可以清空</span><input data-scene class="text_pole"></label>
                <label>跳过词 <span class="novel-workflow-hint">跟在场面词后面才算的说法（「翌日」这类单独出现太常见）</span><input data-skip class="text_pole"></label>
                <div class="novel-workflow-find">
                    <button data-scan type="button" class="menu_button">扫描全书</button>
                    <label><input data-only-skip type="checkbox" checked> 只看更像一笔带过的</label>
                    <label title="列表和队列里不显示原文和命中的词，只显示在哪一章、全书百分之几。还没读到那里、不想被剧透时用"><input data-spoiler type="checkbox"> 防剧透：不显示原文</label>
                </div>
                <span data-scan-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
                <div data-candidates class="novel-workflow-lookup-list novel-workflow-cands"></div>
                <div class="novel-workflow-actions">
                    <button data-add-picked type="button" class="menu_button" disabled>把勾选的加进队列</button>
                    <button data-pick-all type="button" class="menu_button">全选</button>
                    <button data-triage type="button" class="menu_button" title="把每一处前后的原文分批发给模型，判断是不是真的略过了一场戏（按词找到的不少只是碰巧提到这个词），顺便认出这场戏里是谁。判「否」的取消勾选">让模型先筛一遍</button>
                    <button data-triage-stop type="button" class="menu_button" hidden>停</button>
                </div>
                <span data-triage-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
                <div class="novel-workflow-route-row">也可以把一整章交给模型：<input data-chapter class="text_pole" placeholder="章号或标题里的字，例：120 或 洞房花烛">
                    <button data-add-chapter type="button" class="menu_button">加这一章</button></div>
                <span data-chapter-status class="novel-workflow-hint"></span>
            </details>
            <details data-group-box>
                <summary>或者：加一条暗线（几场按顺序推进的戏）</summary>
                <p class="novel-workflow-hint">原文基本不动，在几处空档里插入一串有先后进展的戏（例：两人私下早有情意，几次独处一步步走近）。插件在本地找这几个人同时出现的地方，模型从里面挑几处、排出每处推进到哪一步，你看过、改过再一处处写。</p>
                <p class="novel-workflow-hint" data-tone="warn">先说清楚：原文其余部分一字不动，所以原文里的其他人到结尾都不会知道这件事，原文后面接不住的事也不能发生；插件不保证全书没有矛盾。要让这件事公开、要改后面的走向，点上面的「改走向、改结局」。</p>
                <label>这条暗线是什么 <span class="novel-workflow-hint">从什么状态开始、最后走到哪</span>
                    <textarea data-group-want class="text_pole" rows="3" placeholder="例：林风和苏晴早有情意，几次独处一步步走近，最后私下定了终身，但到结尾谁也没说破。"></textarea></label>
                <div class="novel-workflow-find">
                    <label class="novel-workflow-grow">人物 <span class="novel-workflow-hint">空格分开，找这几个人同一段里出现的地方</span><input data-group-names class="text_pole" placeholder="例：林风 苏晴"></label>
                    <label>大约 <input data-group-steps class="text_pole novel-workflow-narrow" type="number" min="1" max="30" step="1"> 处</label>
                </div>
                <div class="novel-workflow-actions">
                    <button data-group-find type="button" class="menu_button">找这几个人同时出现的地方</button>
                    <button data-group-plan type="button" class="menu_button" title="把这条暗线和找到的地方（每处一句原文）发给模型：它整理一份设定，挑几处、写出每处推进到哪一步">让模型排阶段</button>
                    <button data-group-stop type="button" class="menu_button" hidden>停</button>
                </div>
                <span data-group-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
                <label data-group-setting-row hidden>设定 <span class="novel-workflow-hint">模型整理的，可以改；组里每一处写的时候都带上</span>
                    <textarea data-group-setting class="text_pole" rows="3"></textarea></label>
                <label data-group-only-row class="novel-workflow-change-head" hidden><input data-group-only type="checkbox" checked> <span>只看挑中的</span></label>
                <div data-group-rows class="novel-workflow-lookup-list novel-workflow-cands"></div>
                <div class="novel-workflow-actions">
                    <button data-group-add type="button" class="menu_button" disabled>把这组加进队列</button>
                </div>
                <div data-groups></div>
            </details>
        </div>
        <div class="novel-workflow-section" data-queue-box hidden>
            <h4>第四步：逐处生成</h4>
            <div class="novel-workflow-actions">
                <button data-run type="button" class="menu_button">生成还没写的</button>
                <button data-run-try type="button" class="menu_button" hidden title="只写排在最前面的几处：先看看这个模型和预设写出来什么样、会不会被拦，再决定要不要全部跑">先试写 ${TRY_COUNT} 处</button>
                <button data-pause type="button" class="menu_button" hidden>暂停</button>
                <span data-run-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            </div>
            <span data-run-plan class="novel-workflow-hint"></span>
            <div data-queue></div>
        </div>
        <div class="novel-workflow-section" data-whole-box hidden>
            <h4>第三步：整本加料</h4>
            <label>这次要加什么 <span class="novel-workflow-hint">和上面的通用要求一起发出去</span>
                <textarea data-whole-want class="text_pole" rows="4" placeholder="例：第三节两人重逢后加一段感情戏；或者：从她拒绝他那里起改成她答应了，后面按这个走向写到结局。"></textarea></label>
            <label class="novel-workflow-change-head"><input data-reroute type="checkbox">
                <span>允许改走向：模型可以选一句话作起点，从那里起到结尾全部重写（不勾时只能插入和替换一两句）</span></label>
            <div class="novel-workflow-actions">
                <button data-whole-run type="button" class="menu_button">生成</button>
                <button data-whole-pause type="button" class="menu_button" hidden>中止</button>
                <span data-whole-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            </div>
            <div data-whole-result></div>
        </div>
        <div class="novel-workflow-section" data-export-box hidden>
            <h4>最后：导出</h4>
            <p class="novel-workflow-hint">把勾选的改动合进原文，导出一份新的 txt（UTF-8）。原文没被勾选改动碰到的地方一字不变。导进 NovelReading 时它是一本新书：原书的阅读进度和 AI 大纲不会跟过来。</p>
            <div class="novel-workflow-actions">
                <button data-export type="button" class="menu_button">导出加料版 txt</button>
                <button data-export-changes type="button" class="menu_button" title="只有新写的部分，每处带章名、全书百分比和前后各一段原文，不用翻整本书">只导出改动</button>
                <button data-export-list type="button" class="menu_button">导出改动清单</button>
                <span data-export-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            </div>
            <label class="novel-workflow-change-head"><input data-export-mark type="checkbox">
                <span>在新写的地方前后加上标记「${MARK_OPEN}」 <span class="novel-workflow-hint">只加在「导出加料版 txt」里。导进阅读器后搜「${MARK_OPEN}」就能一处处跳着看</span></span></label>
            <div class="novel-workflow-find">
                <label>原书读到 <input data-read-percent class="text_pole novel-workflow-narrow" type="number" min="0" max="100" step="0.1"> %</label>
                <span data-read-mapped class="novel-workflow-hint">填上原书的阅读进度，告诉你在加料版里是百分之几（加料版是一本新书，进度不会跟过来）</span>
            </div>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const titleInput = $('[data-title]');
    const fileInput = $('[data-file]');
    const pickFile = $('[data-pick-file]');
    pickFile.addEventListener('click', () => fileInput.click());
    const info = $('[data-info]');
    const wantInput = $('[data-want]');
    const namesInput = $('[data-names]');
    const sceneInput = $('[data-scene]');
    const skipInput = $('[data-skip]');
    const strongInput = $('[data-strong]');
    const spoilerBox = $('[data-spoiler]');
    const markBox = $('[data-export-mark]');
    const readPercent = $('[data-read-percent]');
    const readMapped = $('[data-read-mapped]');
    const runPlan = $('[data-run-plan]');
    const triageStatus = $('[data-triage-status]');
    const onlySkip = $('[data-only-skip]');
    const candidatesBox = $('[data-candidates]');
    const scanStatus = $('[data-scan-status]');
    const runStatus = $('[data-run-status]');
    const queueBox = $('[data-queue]');
    const wholeWant = $('[data-whole-want]');
    const rerouteBox = $('[data-reroute]');
    const wholeStatus = $('[data-whole-status]');
    const wholeResult = $('[data-whole-result]');
    const exportStatus = $('[data-export-status]');
    const findInput = $('[data-find]');
    const findStatus = $('[data-find-status]');
    const findList = $('[data-find-list]');
    const percentInput = $('[data-percent]');
    const readerBox = $('[data-reader-box]');
    const reader = $('[data-reader]');
    const parasBox = $('[data-paras]');
    const readerWhere = $('[data-reader-where]');
    const pickBox = $('[data-pick]');
    const pickWant = $('[data-pick-want]');
    const pickTarget = $('[data-pick-target]');
    const pickReplace = $('[data-pick-replace]');
    const pickStatus = $('[data-pick-status]');
    const groupWant = $('[data-group-want]');
    const groupNames = $('[data-group-names]');
    const groupSteps = $('[data-group-steps]');
    const groupStatus = $('[data-group-status]');
    const groupSetting = $('[data-group-setting]');
    const groupOnly = $('[data-group-only]');
    const groupRows = $('[data-group-rows]');
    const groupsBox = $('[data-groups]');
    const buttons = Object.fromEntries(['scan', 'add-picked', 'add-chapter', 'run', 'pause', 'whole-run', 'whole-pause', 'export', 'export-changes', 'export-list',
        'find-run', 'jump', 'read-start', 'read-last', 'reader-close', 'reader-prev', 'reader-next', 'pick-run', 'pick-add', 'pick-more', 'pick-delete',
        'run-try', 'pick-all', 'triage', 'triage-stop', 'group-find', 'group-plan', 'group-stop', 'group-add',
        'route-find', 'go-one', 'go-scan', 'go-group', 'go-fork', 'probe']
        .map(name => [name, $(`[data-${name}]`)]));

    let text = '';
    let sections = [];
    let job = null;
    let candidates = [];
    // 全书分段和段落样式：导入时算一次。看正文、搜索、落改动都按它来
    let paraIndex = null;
    let style = null;
    let win = { first: 0, last: 0 };
    // 选中的段：从 pickedPara 到 pickedEnd（含）。只点一段时两个相等
    let pickedPara = -1;
    let pickedEnd = -1;
    // 点了「连着选几段…」之后，下一次点正文是在定范围的另一头
    let extending = false;
    let hit = { para: -1, words: [] };
    // 队列里展开着的几处：每次重画队列都会重建节点，不记下来的话刚展开的又合上了
    const openSpots = new Set();
    const openFollow = new Set();
    const picked = new Set();
    let running = false;
    // 正在让模型筛候选（也算 running：不许关弹窗、不许同时生成）
    let triaging = false;
    // 正在让模型排暗线的阶段（也算 running）
    let planning = false;
    // 正在给暗线草稿里第几处换位置：这时点正文里的一段，是把那一处挪过去，不是选中
    let moving = -1;
    let stopRequested = false;
    let controller = null;
    let saveTimer = null;
    // 第一屏提词、试写的短请求正在跑：不算 running（不挡关弹窗，回来写到关掉的弹窗上也不碍事），只防重复点
    let routing = false;
    const routeWant = $('[data-route-want]');
    const routeQuery = $('[data-route-query]');
    const routeStatus = $('[data-route-status]');
    const routeAdviceBox = $('[data-route-advice]');
    const probeStatus = $('[data-probe-status]');
    const probeOut = $('[data-probe-out]');

    const picker = buildRoutePicker(getContext, ['spice'], { busy: () => running, onChange: () => refresh() });
    $('[data-picker]').append(picker.root);

    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        onClosing: () => {
            if (running) notice('正在生成，请先点「暂停」或「中止」（已生成的都存着，下次打开还在）。', 'warning');
            else void saveJob();
            return !running;
        },
    });

    const mode = () => root.querySelector('input[name="nws-mode"]:checked').value;
    // 成批跑和筛选要几分钟到几十分钟：手机切到后台会被冻结、请求断掉。和自动写本卷共用同一个开关
    // 只停自己开的：自动写本卷可能正在别的对话里跑着，它开的保活不能被这边顺手关掉
    let keepAliveMine = false;
    function holdAwake() {
        if (getSettings(getContext()).autopilotKeepAlive === false || keepAliveState().on) return;
        startKeepAlive();
        keepAliveMine = true;
    }
    function releaseAwake() {
        if (keepAliveMine) stopKeepAlive();
        keepAliveMine = false;
    }

    async function saveJob() {
        if (!job) return;
        clearTimeout(saveTimer);
        saveTimer = null;
        job.updatedAt = Date.now();
        try {
            await store().setItem(jobKey(job.hash), job);
        } catch (error) {
            console.warn('[novel-writing-workflow] 保存加料进度失败。', error);
        }
    }

    function scheduleSave() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => void saveJob(), 800);
    }

    /** 表单上的要求、人物、词表随时写回进度：关了弹窗、刷新页面都还在 */
    function syncForm() {
        if (!job) return;
        job.title = titleInput.value.trim() || job.title;
        job.want = wantInput.value;
        job.names = namesInput.value;
        job.sceneWords = sceneInput.value;
        job.skipWords = skipInput.value;
        job.strongWords = strongInput.value;
        job.spoiler = spoilerBox.checked;
        job.mark = markBox.checked;
        job.mode = mode();
        job.whole.want = wholeWant.value;
        job.whole.reroute = rerouteBox.checked;
        job.route = { want: routeWant.value, query: routeQuery.value };
        const draft = groupDraft();
        draft.want = groupWant.value;
        draft.names = groupNames.value;
        draft.steps = Math.max(1, Math.round(Number(groupSteps.value) || DEFAULT_STEPS));
        draft.setting = groupSetting.value;
        scheduleSave();
    }
    for (const field of [titleInput, wantInput, namesInput, sceneInput, skipInput, strongInput, wholeWant, groupWant, groupNames, groupSteps, groupSetting, routeWant, routeQuery]) {
        field.addEventListener('input', syncForm);
    }
    routeWant.addEventListener('input', () => refresh());
    routeQuery.addEventListener('input', () => refresh());

    /** 暗线的草稿：还没加进队列的那一组（找到的地方、模型排的阶段）。存在进度里：排阶段花了一次请求，关了弹窗不能丢 */
    function groupDraft() {
        job.groupDraft ??= { want: '', names: '', steps: DEFAULT_STEPS, setting: '', rows: [], planned: false };
        return job.groupDraft;
    }
    rerouteBox.addEventListener('change', syncForm);
    for (const radio of root.querySelectorAll('input[name="nws-mode"]')) {
        radio.addEventListener('change', () => {
            syncForm();
            refresh();
        });
    }

    function wholeAllowed() {
        return text.length <= wholeLimit(spiceCap(getContext()));
    }

    function acceptedCount() {
        return job ? jobEdits(job).length : 0;
    }

    function refresh() {
        const hasBook = Boolean(job && text);
        const whole = mode() === 'whole';
        $('[data-need-book]').hidden = !hasBook;
        $('[data-route-box]').hidden = !hasBook;
        buttons['route-find'].disabled = running || routing || (!routeWant.value.trim() && !routeQuery.value.trim());
        buttons.probe.disabled = running || routing;
        buttons['go-fork'].hidden = !onFork;
        $('[data-spots-box]').hidden = !hasBook || whole;
        $('[data-queue-box]').hidden = !hasBook || whole || !job.spots.length;
        $('[data-whole-box]').hidden = !hasBook || !whole;
        $('[data-export-box]').hidden = !hasBook;
        fileInput.disabled = pickFile.disabled = running;
        const limit = wholeLimit(spiceCap(getContext()));
        const wholeRadio = root.querySelector('input[name="nws-mode"][value="whole"]');
        wholeRadio.disabled = running || !hasBook || !wholeAllowed();
        $('[data-whole-hint]').textContent = !hasBook ? '' : wholeAllowed()
            ? `这本 ${wan(text.length)} 字，可以整本发（整本上限按当前模型约 ${wan(limit)} 字）。长一点的书整本发容易漏看细节，只是加几处场面的话逐处更准。`
            : `这本 ${wan(text.length)} 字，超过整本一次能发的约 ${wan(limit)} 字，只能逐处加料。想从某处起改走向，点上面的「改走向、改结局」。`;
        for (const radio of root.querySelectorAll('input[name="nws-mode"]')) radio.disabled ||= running;
        buttons.scan.disabled = running;
        buttons['pick-all'].disabled = buttons.triage.disabled = running || !candidates.length;
        buttons.triage.hidden = triaging;
        buttons['triage-stop'].hidden = !triaging;
        buttons['add-picked'].disabled = running || !picked.size;
        buttons['add-picked'].textContent = picked.size ? `把勾选的 ${picked.size} 处加进队列` : '把勾选的加进队列';
        buttons['add-chapter'].disabled = running;
        const pending = job?.spots.filter(spot => spot.status !== 'done' && !spot.del).length ?? 0;
        buttons.run.hidden = running;
        buttons.run.disabled = !pending;
        buttons.run.textContent = pending ? `生成还没写的（${pending} 处）` : '都生成过了';
        // 处数多了才给「先试写」：三五处直接全跑就是了
        buttons['run-try'].hidden = running || pending <= TRY_COUNT + 1;
        buttons.pause.hidden = !running || whole || triaging || planning;
        const chosen = job?.groupDraft?.rows?.filter(row => row.on).length ?? 0;
        buttons['group-find'].disabled = running;
        buttons['group-plan'].disabled = running;
        buttons['group-plan'].hidden = planning;
        buttons['group-stop'].hidden = !planning;
        buttons['group-add'].disabled = running || !chosen;
        buttons['group-add'].textContent = chosen ? `把挑中的 ${chosen} 处加进队列` : '把这组加进队列';
        buttons['whole-run'].hidden = running;
        buttons['whole-run'].textContent = job?.whole.result ? '重新生成' : '生成';
        buttons['whole-pause'].hidden = !running || !whole;
        buttons.export.disabled = buttons['export-changes'].disabled = buttons['export-list'].disabled = running || !acceptedCount();
        for (const name of ['pick-run', 'pick-add', 'pick-more', 'pick-delete']) buttons[name].disabled = running || pickedPara < 0;
        const last = job?.readPos > 0 ? job.readPos : 0;
        buttons['read-last'].hidden = !last;
        if (last) buttons['read-last'].textContent = `回到上次看到的地方（${percentAt(text.length, last)}%）`;
        for (const node of root.querySelectorAll('[data-spot-action]')) node.disabled = running || node.dataset.locked === '1';
        picker.refresh();
    }

    function showInfo() {
        if (!text) {
            info.textContent = '';
            return;
        }
        const named = sections.some(section => !section.title.startsWith('第 '));
        const wrap = paraIndex?.wrap;
        const wrapNote = wrap ? ` · 这本是硬换行排版（每行约 ${wrap.unit === 'char' ? wrap.size : Math.round(wrap.size / 2)} 字），看正文时已把行并回段落` : '';
        info.textContent = `${job?.charset ? `${job.charset} · ` : ''}${wan(text.length)} 字 · ${named ? `认出 ${sections.length} 章` : `没认出章节标题，按字数分成 ${sections.length} 段`}${wrapNote}`;
    }

    /* ---- 导入与接回 ---- */

    function applyJob(saved) {
        titleInput.value = saved.title;
        wantInput.value = saved.want ?? '';
        namesInput.value = saved.names ?? '';
        sceneInput.value = saved.sceneWords ?? DEFAULT_SCENE_WORDS.join(' ');
        skipInput.value = saved.skipWords ?? DEFAULT_SKIP_WORDS.join(' ');
        strongInput.value = saved.strongWords ?? DEFAULT_STRONG_WORDS.join(' ');
        spoilerBox.checked = Boolean(saved.spoiler);
        markBox.checked = Boolean(saved.mark);
        readPercent.value = '';
        triageStatus.textContent = '';
        wholeWant.value = saved.whole?.want ?? '';
        rerouteBox.checked = Boolean(saved.whole?.reroute);
        routeWant.value = saved.route?.want ?? '';
        routeQuery.value = saved.route?.query ?? '';
        routeStatus.textContent = '';
        routeAdviceBox.replaceChildren();
        routeAdviceBox.hidden = true;
        probeStatus.textContent = '';
        probeOut.hidden = true;
        const radio = root.querySelector(`input[name="nws-mode"][value="${saved.mode === 'whole' ? 'whole' : 'spots'}"]`);
        radio.checked = true;
        candidates = [];
        picked.clear();
        candidatesBox.replaceChildren();
        scanStatus.textContent = '';
        pickTarget.value = String(saved.target ?? DEFAULT_TARGET);
        // 之前用过扫描的，把扫描那一块展开着，不然看起来像是功能没了
        $('[data-scan-box]').open = saved.spots.some(spot => !spot.at || spot.scan);
        closeReader();
        findInput.value = '';
        findStatus.textContent = '';
        findList.replaceChildren();
        findList.hidden = true;
        openSpots.clear();
        openFollow.clear();
        const draft = saved.groupDraft ?? {};
        groupWant.value = draft.want ?? '';
        groupNames.value = draft.names ?? saved.names ?? '';
        groupSteps.value = String(draft.steps ?? DEFAULT_STEPS);
        groupSetting.value = draft.setting ?? '';
        groupStatus.textContent = '';
        groupStatus.dataset.tone = '';
        moving = -1;
        $('[data-group-box]').open = Boolean(saved.groups?.length || draft.rows?.length);
    }

    async function openBook(source, saved, charset) {
        text = source;
        sections = bookSections(text);
        paraIndex = buildParagraphs(text);
        style = pickStyle(text, paraIndex);
        const hash = hashText(text);
        job = saved ?? (await store().getItem(jobKey(hash)));
        if (job?.v !== JOB_VERSION) {
            job = emptyJob(hash, titleInput.value.trim() || '小说', charset, text.length);
            await store().setItem(textKey(hash), text);
            await saveJob();
        }
        if (charset) job.charset = charset;
        applyJob(job);
        const usable = resumeMode(job, wholeAllowed());
        if (usable !== job.mode) {
            job.mode = usable;
            root.querySelector('input[name="nws-mode"][value="spots"]').checked = true;
            scheduleSave();
        }
        $('[data-resume]').replaceChildren();
        showInfo();
        renderQueue();
        renderGroupRows();
        renderWhole();
        refresh();
    }

    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
            const { text: decoded, charset } = decode(await file.arrayBuffer());
            if (!titleInput.value.trim()) titleInput.value = file.name.replace(/\.txt$/i, '');
            await openBook(decoded.replace(/\r\n?/g, '\n'), null, charset);
            const done = job.spots.filter(spot => spot.status === 'done').length;
            if (job.spots.length) runStatus.textContent = `这本书之前加过料：队列里 ${job.spots.length} 处，已生成 ${done} 处。`;
        } catch (error) {
            info.textContent = `读取失败：${error.message}`;
        } finally {
            fileInput.value = '';
        }
    });

    async function renderResume() {
        const box = $('[data-resume]');
        box.replaceChildren();
        const list = await savedJobs();
        if (!list.length) return;
        box.className = 'novel-workflow-section';
        box.append(el('h4', '', '保存的加料进度'));
        for (const saved of list) {
            const row = el('div', 'novel-workflow-saved-row');
            const done = saved.spots.filter(spot => spot.status === 'done').length;
            const label = saved.mode === 'whole' ? `整本${saved.whole?.result ? '，已生成' : ''}` : `${saved.spots.length} 处，已生成 ${done} 处`;
            row.append(el('span', '', `《${saved.title}》 ${wan(saved.chars ?? 0)} 字 · ${label}`));
            const resume = el('button', 'menu_button', '接回');
            resume.type = 'button';
            resume.addEventListener('click', async () => {
                const source = await store().getItem(textKey(saved.hash));
                if (!source) {
                    notice('这本书的原文不在浏览器里了，请重新选择 txt（选同一个文件会自动接回进度）。', 'warning');
                    return;
                }
                await openBook(source, saved, saved.charset);
            });
            const drop = el('button', 'menu_button', '丢弃');
            drop.type = 'button';
            drop.addEventListener('click', async () => {
                if (job?.hash === saved.hash) {
                    notice('这份进度正在用着，不能丢弃。', 'warning');
                    return;
                }
                await store().removeItem(jobKey(saved.hash));
                await store().removeItem(textKey(saved.hash));
                row.remove();
            });
            row.append(resume, drop);
            box.append(row);
        }
    }

    /* ---- 找加料点 ---- */

    buttons.scan.addEventListener('click', () => {
        const sceneWords = splitWords(sceneInput.value);
        const strongWords = splitWords(strongInput.value);
        if (!sceneWords.length && !strongWords.length) {
            scanStatus.textContent = '「一笔带过的说法」和「场面词」至少填一栏。';
            return;
        }
        const result = scanCandidates(text, sections, { sceneWords, skipWords: splitWords(skipInput.value), strongWords });
        candidates = result.candidates;
        picked.clear();
        triageStatus.textContent = '';
        renderCandidates(result.truncated);
        refresh();
    });
    onlySkip.addEventListener('change', () => renderCandidates(0));
    spoilerBox.addEventListener('change', () => {
        syncForm();
        renderCandidates(0);
        renderGroupRows();
        renderQueue();
    });

    /** 这个候选落在原文哪里（换掉哪一句 / 接在哪一句后面）。算一次记在候选上：列表、查重、入队都要用 */
    function candidateSpot(item) {
        item.spot ??= scanSpot({ text, index: paraIndex, sections, candidate: item, target: job.target ?? DEFAULT_TARGET });
        return item.spot;
    }

    const candidateQueued = item => job.spots.some(spot => spot.id === candidateSpot(item).id || (!spot.at && spot.pos === item.pos));
    const shownCandidates = () => candidates.filter(item => !onlySkip.checked || item.kind !== 'plain');
    const VERDICT_LABELS = { yes: '是', no: '否', unsure: '拿不准' };

    function renderCandidates(truncated) {
        candidatesBox.replaceChildren();
        const shown = shownCandidates();
        const hide = spoilerBox.checked;
        for (const item of shown) {
            const row = el('label', 'novel-workflow-cand');
            const box = el('input');
            box.type = 'checkbox';
            const inQueue = candidateQueued(item);
            box.checked = picked.has(item.pos);
            box.disabled = inQueue;
            box.addEventListener('change', () => {
                if (box.checked) picked.add(item.pos);
                else picked.delete(item.pos);
                refresh();
            });
            const spot = candidateSpot(item);
            const verdict = job.triage?.[item.pos];
            if (verdict?.verdict === 'no') row.dataset.off = '1';
            const why = item.kind === 'strong' ? `一笔带过的说法「${item.skip.join('、')}」`
                : [item.words.join('、'), item.skip.length ? `后接「${item.skip.join('、')}」` : item.kind === 'tail' ? '在这一章结尾' : ''].filter(Boolean).join(' · ');
            const tags = [
                hide ? '' : why,
                verdict ? `模型：${VERDICT_LABELS[verdict.verdict]}${verdict.blocked ? '（筛的时候被拦了，多半就是）' : ''}${verdict.names?.length && !hide ? ` · ${verdict.names.join('、')}` : ''}` : '',
                inQueue ? '已在队列' : '',
            ].filter(Boolean).join(' · ');
            // 位置已经按那句话定好了，写在这里；不对的可以翻到正文里自己点
            const place = hide ? '' : spot.replace ? `→ 换掉「${spot.snippet}」` : `→ 接在「${spot.snippet}」后面`;
            const look = el('button', 'menu_button', '到正文里点');
            look.type = 'button';
            look.title = '翻到正文里这个地方，自己点中一段再写：上面定的位置不对时用';
            look.addEventListener('click', event => {
                event.preventDefault();
                openReader(item.pos, [...item.words, ...item.skip]);
                readerBox.scrollIntoView({ block: 'start' });
            });
            // 一行挤不下：章名和怎么找到的一行，定好的位置一行，前后的原文一行
            const body = el('div');
            const head = el('div');
            head.append(el('b', '', `${item.section.title} · ${percentAt(text.length, item.pos)}%`), el('span', 'novel-workflow-hint', ` ${tags}`));
            body.append(head);
            if (!hide) body.append(el('div', '', place), el('div', 'novel-workflow-hint', item.snippet));
            row.append(box, body, look);
            candidatesBox.append(row);
        }
        const count = kind => candidates.filter(item => item.kind === kind).length;
        const plain = count('plain');
        const parts = [
            count('skip') ? `场面词后面跟着跳过词或一笔带过的说法 ${count('skip')} 处` : '',
            count('tail') ? `场面词落在一章结尾 ${count('tail')} 处` : '',
            count('strong') ? `一笔带过的说法单独出现 ${count('strong')} 处` : '',
        ].filter(Boolean).join('，');
        scanStatus.textContent = candidates.length
            ? `${parts ? `更像一笔带过的：${parts}。` : '没有特别像一笔带过的。'}${plain ? `只是提到了场面词的 ${plain} 处${onlySkip.checked ? '，已隐藏' : ''}。` : ''}${truncated ? `还有 ${truncated} 处没列出，换更具体的词再扫。` : ''}按关键词找的，可能有遗漏。勾选要补的，加进队列。`
            : '没找到。换几个词再试，或者直接在下面指定章。';
    }

    buttons['pick-all'].addEventListener('click', () => {
        // 模型判了「否」的不跟着全选；都选上了再点一次是全部取消
        const free = shownCandidates().filter(item => !candidateQueued(item) && job.triage?.[item.pos]?.verdict !== 'no');
        const all = free.length && free.every(item => picked.has(item.pos));
        for (const item of free) {
            if (all) picked.delete(item.pos);
            else picked.add(item.pos);
        }
        renderCandidates(0);
        refresh();
    });

    /* ---- 让模型先筛一遍 ---- */

    buttons.triage.addEventListener('click', async () => {
        if (running) return;
        const list = shownCandidates().filter(item => !candidateQueued(item) && !job.triage?.[item.pos]);
        if (!list.length) {
            triageStatus.textContent = '列出来的都筛过了（或者已经在队列里）。';
            return;
        }
        syncForm();
        running = true;
        triaging = true;
        stopRequested = false;
        job.triage ??= {};
        const queue = triageBatches(text, list);
        const retried = new Set();
        const judged = () => list.filter(item => job.triage[item.pos]).length;
        let stopNote = '';
        refresh();
        holdAwake();
        try {
            while (queue.length && !stopRequested) {
                const batch = queue.shift();
                triageStatus.textContent = `正在筛：${judged()} / ${list.length} 处…`;
                controller = new AbortController();
                const releaseToasts = captureToasts();
                try {
                    const raw = await runTask(getContext(), 'spice', {
                        // 附加要求按单独的名字取：写正文的那条（文风、尺度）不该带进筛选的请求
                        promptId: 'spiceTriage', system: TRIAGE_INSTRUCTIONS, user: triageRequest({ title: job.title, text, want: job.want, batch }),
                        format: TRIAGE_FORMAT, lead: TRIAGE_LEAD, reminder: TRIAGE_REMINDER, signal: controller.signal,
                    });
                    const parsed = parseTriage(raw, batch.length);
                    const again = [];
                    batch.forEach((item, i) => {
                        if (parsed.verdicts[i]) job.triage[item.pos] = parsed.verdicts[i];
                        // 模型漏掉的编号再问一次；第二次还漏就记成拿不准，留给作者自己看
                        else if (retried.has(item)) job.triage[item.pos] = { verdict: 'unsure', names: [] };
                        else {
                            retried.add(item);
                            again.push(item);
                        }
                    });
                    if (again.length) queue.push(again);
                } catch (error) {
                    const toasts = releaseToasts();
                    if (error?.name === ABORT_NAME) break;
                    const fail = failureKind(error?.message, toasts);
                    if (fail.kind !== 'blocked' && !isGenericError(error?.message ?? '')) {
                        stopNote = `${fail.note}。已停下，筛过的都记着。`;
                        break;
                    }
                    // 被拦：对半拆开再问，拆到只剩一个还被拦，多半就是要找的那种内容，记成「是」
                    if (batch.length > 1) queue.unshift(batch.slice(0, Math.ceil(batch.length / 2)), batch.slice(Math.ceil(batch.length / 2)));
                    else job.triage[batch[0].pos] = { verdict: 'yes', names: [], blocked: true };
                } finally {
                    releaseToasts();
                    controller = null;
                }
            }
        } finally {
            releaseAwake();
            running = false;
            triaging = false;
            // 判了「是」和「拿不准」的勾上，「否」的不勾：筛完直接点「加进队列」就行
            for (const item of list) {
                const verdict = job.triage[item.pos]?.verdict;
                if (verdict === 'no') picked.delete(item.pos);
                else if (verdict) picked.add(item.pos);
            }
            await saveJob();
            renderCandidates(0);
            refresh();
        }
        const tally = verdict => list.filter(item => job.triage[item.pos]?.verdict === verdict).length;
        triageStatus.textContent = `${stopNote || (stopRequested ? '已停下。' : '筛完了。')}是 ${tally('yes')} 处，拿不准 ${tally('unsure')} 处，否 ${tally('no')} 处${judged() < list.length ? `，还有 ${list.length - judged()} 处没筛` : ''}。「是」和「拿不准」的已经勾上，「否」的没勾（觉得判错了可以自己勾）。`;
        triageStatus.dataset.tone = stopNote ? 'warn' : '';
    });
    buttons['triage-stop'].addEventListener('click', () => {
        stopRequested = true;
        controller?.abort();
    });

    function addSpot({ pos, snippet = '', want = '' }) {
        // 按 id 查重，不按位置：作者在正文里点中的那一处（id 是 p 开头）可以和扫描出来的落在同一个位置上
        if (job.spots.some(spot => spot.id === `s${pos}`)) return false;
        const section = sectionAt(sections, pos);
        job.spots.push({ id: `s${pos}`, pos, sectionTitle: section?.title ?? '', snippet, want, status: 'pending', note: '', result: null });
        job.spots.sort((a, b) => a.pos - b.pos);
        return true;
    }

    buttons['add-picked'].addEventListener('click', async () => {
        let added = 0;
        for (const item of candidates) {
            if (!picked.has(item.pos) || candidateQueued(item)) continue;
            // 位置由本地按那句话定好，和自己点的走同一条路（模型只写正文）。筛的时候认出的人物记在这一处上，查前文摘录时用
            const spot = { ...structuredClone(candidateSpot(item)), target: job.target ?? DEFAULT_TARGET };
            const names = job.triage?.[item.pos]?.names;
            if (names?.length) spot.names = names;
            job.spots.push(spot);
            added++;
        }
        job.spots.sort((a, b) => a.pos - b.pos);
        picked.clear();
        await saveJob();
        renderCandidates(0);
        renderQueue();
        runStatus.textContent = `加进队列 ${added} 处。每处可以单独补充要求，然后点「生成还没写的」${added > TRY_COUNT + 1 ? `；第一次用这个模型和预设，建议先点「先试写 ${TRY_COUNT} 处」` : ''}。`;
        refresh();
    });

    buttons['add-chapter'].addEventListener('click', async () => {
        const query = $('[data-chapter]').value.trim();
        const status = $('[data-chapter-status]');
        if (!query) return;
        const number = /^\d+$/.test(query) ? Number(query) : null;
        const matches = sections.filter(section => (number !== null ? section.number === number : section.title.includes(query)));
        if (!matches.length) {
            status.textContent = number !== null ? `没找到标题是「第${number}章」的一章。` : `没有标题里带「${query}」的章。`;
            return;
        }
        if (matches.length > 1) {
            const list = `${matches.slice(0, 5).map(section => section.title).join('、')}${matches.length > 5 ? '……' : ''}`;
            status.textContent = number !== null
                ? `有 ${matches.length} 章都是第${number}章（分卷后章号重新编过）：${list}。改填标题里的字来区分。`
                : `有 ${matches.length} 章标题里带「${query}」：${list}。写得再具体些。`;
            return;
        }
        const section = matches[0];
        const added = addSpot({ pos: section.start });
        status.textContent = added ? `已加入「${section.title}」。整章加料要在这一处的要求里写清楚加在哪、加什么。` : '这一章已经在队列里了。';
        await saveJob();
        renderQueue();
        refresh();
    });

    /* ---- 暗线：一组按顺序推进的改动 ---- */

    const groupOf = spot => job?.groups?.find(group => group.id === spot.group) ?? null;
    // 列表太长时只列前面这么多处：模型排的时候是在全书里均匀看的，这里只是给人挑
    const GROUP_SHOW = 400;

    /** 暗线草稿的表：找到的每一处一行（勾选 / 在哪、接在哪一段后面、这一处推进到哪一步 / 换位置） */
    function renderGroupRows() {
        groupRows.replaceChildren();
        const draft = job?.groupDraft;
        const rows = draft?.rows ?? [];
        $('[data-group-setting-row]').hidden = !draft?.planned;
        $('[data-group-only-row]').hidden = !draft?.planned;
        if (!rows.length || !paraIndex) {
            refresh();
            return;
        }
        const hide = spoilerBox.checked;
        const shown = draft.planned && groupOnly.checked ? rows.filter(row => row.on) : rows;
        for (const row of shown.slice(0, GROUP_SHOW)) {
            const at = rows.indexOf(row);
            const line = el('div', 'novel-workflow-cand');
            const box = el('input');
            box.type = 'checkbox';
            box.checked = Boolean(row.on);
            box.addEventListener('change', () => {
                row.on = box.checked;
                scheduleSave();
                refresh();
            });
            const body = el('div');
            const head = el('div');
            head.append(el('b', '', `${row.section} · ${percentAt(text.length, row.start)}%`),
                el('span', 'novel-workflow-hint', ` 同时出现在 ${row.paras} 段里${row.moved ? ' · 位置改过' : ''}`));
            body.append(head);
            if (!hide) {
                const after = paraText(text, paraIndex, row.last);
                body.append(el('div', '', `→ 接在「${after.slice(0, 30)}${after.length > 30 ? '…' : ''}」后面`), el('div', 'novel-workflow-hint', row.snippet));
            }
            // 一句「从什么状态到什么状态」常常一行放不下，手机上更窄
            const step = el('textarea', 'text_pole');
            step.rows = 2;
            step.placeholder = '这一处推进到哪一步（勾上的要写）';
            step.value = row.step ?? '';
            step.addEventListener('input', () => {
                row.step = step.value;
                // 写了推进到哪一步，就是要这一处
                if (step.value.trim() && !row.on) {
                    row.on = box.checked = true;
                    refresh();
                }
                scheduleSave();
            });
            body.append(step);
            const move = el('button', 'menu_button', moving === at ? '取消换位置' : '换位置');
            move.type = 'button';
            move.title = '翻到正文里这个地方，点一段：这一处改成接在那一段后面写';
            move.addEventListener('click', event => {
                event.preventDefault();
                if (moving === at) {
                    moving = -1;
                    findStatus.textContent = '';
                    renderGroupRows();
                    return;
                }
                moving = at;
                openReader(paraIndex.starts[row.last]);
                pickBox.hidden = true;
                findStatus.textContent = `暗线：点正文里的一段，「${row.section}」这一处就改成接在那一段后面写。`;
                renderGroupRows();
                readerBox.scrollIntoView({ block: 'start' });
            });
            line.append(box, body, move);
            groupRows.append(line);
        }
        if (shown.length > GROUP_SHOW) groupRows.append(el('div', 'novel-workflow-hint', `只列出了前 ${GROUP_SHOW} 处（一共 ${shown.length} 处）。多写一个人名能少很多。`));
        refresh();
    }
    groupOnly.addEventListener('change', renderGroupRows);

    /** 暗线草稿里第 moving 处改成接在第 para 段后面 */
    function moveRow(para) {
        const row = job.groupDraft?.rows?.[moving];
        moving = -1;
        if (!row) return;
        row.last = para;
        row.end = paraIndex.ends[para];
        if (para < row.first) {
            row.first = para;
            row.start = paraIndex.starts[para];
        }
        row.section = sectionAt(sections, row.start)?.title ?? '';
        row.moved = true;
        findStatus.textContent = `暗线这一处改成接在「${paraText(text, paraIndex, para).slice(0, 20)}…」后面了。`;
        scheduleSave();
        renderGroupRows();
    }

    function findMeetings() {
        syncForm();
        const draft = groupDraft();
        const names = splitWords(draft.names);
        groupStatus.dataset.tone = '';
        if (!names.length) {
            groupStatus.textContent = '先写人物（两个字以上的名字，空格分开）。';
            return false;
        }
        const scenes = meetings(text, paraIndex, sections, names);
        draft.rows = scenes.map(scene => ({ ...scene, step: '', on: false }));
        draft.planned = false;
        draft.setting = groupSetting.value = '';
        moving = -1;
        groupStatus.textContent = scenes.length
            ? `${names.length > 1 ? `${names.join('、')}同一段里出现` : `「${names[0]}」出现`}的地方，隔得近的并成一处，一共 ${scenes.length} 处。${names.length === 1 ? '只写了一个人，地方会很多；暗线是两个人之间的，把另一个也写上。' : ''}下一步点「让模型排阶段」；也可以自己勾几处、写上每处推进到哪一步。`
            : `没找到${names.length > 1 ? '这几个人同一段里出现' : '这个名字'}的地方：换个称呼（原文里常用的叫法）再试。`;
        scheduleSave();
        renderGroupRows();
        return scenes.length > 0;
    }
    buttons['group-find'].addEventListener('click', () => findMeetings());

    buttons['group-plan'].addEventListener('click', async () => {
        if (running) return;
        syncForm();
        const draft = groupDraft();
        if (!draft.want.trim()) {
            groupStatus.textContent = '先写这条暗线是什么。';
            groupStatus.dataset.tone = 'warn';
            return;
        }
        if (!draft.rows.length && !findMeetings()) return;
        const picked = sampleMeetings(draft.rows.length);
        running = true;
        planning = true;
        stopRequested = false;
        groupStatus.dataset.tone = '';
        groupStatus.textContent = `正在让模型排阶段（发出 ${picked.length} 处的摘句）…`;
        refresh();
        controller = new AbortController();
        const releaseToasts = captureToasts();
        try {
            const raw = await runTask(getContext(), 'spice', {
                // 附加要求按单独的名字取：写正文的那条（文风、尺度）不该带进排阶段的请求
                promptId: 'spiceGroup', system: PLAN_INSTRUCTIONS,
                user: planRequest({ title: job.title, text, want: draft.want, names: splitWords(draft.names), scenes: draft.rows, picked, steps: draft.steps }),
                format: PLAN_FORMAT, lead: PLAN_LEAD, reminder: PLAN_REMINDER, markers: PLAN_MARKERS, signal: controller.signal,
            });
            const plan = parsePlan(raw, picked.length);
            if (plan.missing) {
                groupStatus.textContent = `模型没按格式排（回复开头：${raw.replace(/\s+/g, ' ').slice(0, 60)}）。再点一次，或者换个模型；也可以自己勾几处、写上每处推进到哪一步。`;
                groupStatus.dataset.tone = 'warn';
            } else {
                for (const row of draft.rows) {
                    row.on = false;
                    row.step = '';
                }
                for (const { n, step } of plan.steps) Object.assign(draft.rows[picked[n - 1]], { on: true, step });
                draft.setting = groupSetting.value = plan.setting || draft.want;
                draft.planned = true;
                groupOnly.checked = true;
                groupStatus.textContent = `排好了：挑了 ${plan.steps.length} 处${plan.complete ? '' : '（回复没写完，后面可能还有几处没排上）'}。看一遍：不合适的取消勾选，改每一处推进到哪一步，位置不对点「换位置」；想加别的地方，去掉「只看挑中的」再勾。设定也可以改。然后点「把这组加进队列」。`;
            }
        } catch (error) {
            const toasts = releaseToasts();
            groupStatus.textContent = error?.name === ABORT_NAME ? '已停下。' : `${failureKind(error?.message, toasts).note}。`;
            groupStatus.dataset.tone = error?.name === ABORT_NAME ? '' : 'warn';
        } finally {
            releaseToasts();
            controller = null;
            running = false;
            planning = false;
            await saveJob();
            renderGroupRows();
        }
    });
    buttons['group-stop'].addEventListener('click', () => {
        stopRequested = true;
        controller?.abort();
    });

    buttons['group-add'].addEventListener('click', async () => {
        syncForm();
        const draft = groupDraft();
        const chosen = draft.rows.filter(row => row.on);
        if (!chosen.length) return;
        const blank = chosen.findIndex(row => !String(row.step ?? '').trim());
        if (blank >= 0) {
            groupStatus.textContent = `挑中的第 ${blank + 1} 处（${chosen[blank].section}）还没写推进到哪一步。`;
            groupStatus.dataset.tone = 'warn';
            return;
        }
        const id = `g${Date.now().toString(36)}`;
        job.groups ??= [];
        // 一口气写完默认关着：后一处接着前一处写，前一处写歪了后面全歪，所以每写完一处停下来让作者看
        job.groups.push({ id, want: draft.want.trim(), names: draft.names, setting: draft.setting.trim() || draft.want.trim(), stepwise: true });
        let added = 0;
        for (const row of chosen) {
            const spot = groupSpot({ text, index: paraIndex, sections, scene: row, step: row.step, group: id, target: job.target ?? DEFAULT_TARGET });
            if (job.spots.some(other => other.id === spot.id)) continue;
            job.spots.push(spot);
            added++;
        }
        job.spots.sort((a, b) => a.pos - b.pos);
        job.groupDraft = { want: '', names: draft.names, steps: draft.steps, setting: '', rows: [], planned: false };
        groupWant.value = groupSetting.value = '';
        groupStatus.textContent = `加进队列 ${added} 处（第四步里标着「暗线」，也列在下面）。默认每写完一处停一下：看过、勾上了，再点「写第 2 处」。`;
        groupStatus.dataset.tone = '';
        await saveJob();
        renderGroupRows();
        renderQueue();
    });

    /** 已经加进队列的暗线：每组一块，设定可以改、写下一处、要不要一口气写完 */
    function renderGroups() {
        groupsBox.replaceChildren();
        if (!job?.groups?.length) return;
        // 组里的各处都移出队列了，这一组也就没了
        job.groups = job.groups.filter(group => groupMembers(job.spots, group.id).length);
        for (const group of job.groups) {
            const members = groupMembers(job.spots, group.id);
            const ready = members.filter(spot => spot.result?.patches?.[0]?.edit && spot.result.patches[0].on).length;
            const block = el('div', 'novel-workflow-group');
            block.append(el('b', '', `暗线：${group.want.slice(0, 30)}${group.want.length > 30 ? '…' : ''}`),
                el('span', 'novel-workflow-hint', ` · 共 ${members.length} 处，写好并勾上 ${ready} 处`));
            const setting = el('textarea', 'text_pole');
            setting.rows = 3;
            setting.value = group.setting ?? '';
            setting.addEventListener('input', () => {
                group.setting = setting.value;
                scheduleSave();
            });
            const settingLabel = el('label', '', '设定 ');
            settingLabel.append(el('span', 'novel-workflow-hint', '组里每一处写的时候都带上；改了只影响之后写的'), setting);
            block.append(settingLabel);
            const row = el('div', 'novel-workflow-actions');
            // 下一处：第一个还没写成（或没勾上）的。后面的都要接着它写
            const ok = spot => Boolean(spot.result?.patches?.[0]?.edit && spot.result.patches[0].on);
            const nextAt = members.findIndex(spot => !ok(spot));
            const next = members[nextAt];
            if (next) {
                // 写好了没勾的那一处只重写它自己：后面已经写好的不跟着重写，要不要重写由作者看了提醒再定
                const rest = next.result ? [next] : members.slice(nextAt).filter(spot => !ok(spot) && !spot.result);
                const label = group.stepwise === false && rest.length > 1 ? `写剩下的 ${rest.length} 处`
                    : next.result ? `重新写第 ${nextAt + 1} 处` : `写第 ${nextAt + 1} 处`;
                const go = el('button', 'menu_button', label);
                go.type = 'button';
                go.dataset.spotAction = '1';
                go.addEventListener('click', () => void runSpots(group.stepwise === false ? rest : [next]));
                row.append(go);
                row.append(el('span', 'novel-workflow-hint', next.result
                    ? `第 ${nextAt + 1} 处写好了但没勾上：展开它看一看，要就勾上；不要就重新写`
                    : `下一处：${next.sectionTitle} · 全书 ${percentAt(text.length, next.pos)}%`));
            } else {
                row.append(el('span', 'novel-workflow-hint', '这一组都写好了。'));
            }
            const all = el('label', 'novel-workflow-change-head');
            const allBox = el('input');
            allBox.type = 'checkbox';
            allBox.checked = group.stepwise === false;
            allBox.addEventListener('change', () => {
                group.stepwise = !allBox.checked;
                scheduleSave();
                renderGroups();
                refresh();
            });
            all.append(allBox, el('span', '', '一口气写完（不在每处后面停下来）'));
            block.append(row, all);
            groupsBox.append(block);
        }
    }

    /* ---- 自己找位置：看正文、搜索、点段落 ---- */

    function spotAt(start) {
        // 暗线的一处和作者自己点的可以落在同一段上（id 不同），这里只找作者点的那种
        return job?.spots.find(spot => spot.at?.start === start && !spot.group) ?? null;
    }

    /**
     * 第 i 段上有没有队列里的一处（重写、删掉连着几段时，中间几段也要标出来）。
     * 按「范围有没有交叠」判，不按段首：扫描出来的位置是段落中间的一句话，不从段首起。
     */
    function spotCovering(i) {
        const start = paraIndex.starts[i];
        const end = paraIndex.ends[i];
        return job?.spots.find(spot => spot.at && spot.at.start < end && spot.at.end > start) ?? null;
    }

    // 删掉的段划线显示；取消勾选（不删了）就按普通的已处理显示
    const queuedMark = spot => (spot.del && spot.result?.patches?.[0]?.on ? 'del' : spot.status === 'done' ? 'done' : 'wait');

    function paraNode(i) {
        const node = el('p');
        node.dataset.para = String(i);
        const body = paraText(text, paraIndex, i);
        const words = i === hit.para ? hit.words.filter(word => body.includes(word)) : [];
        if (words.length) {
            // 命中的词标出来：一段几百字，不标的话要自己再找一遍
            const re = new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
            let cursor = 0;
            for (const match of body.matchAll(re)) {
                node.append(document.createTextNode(body.slice(cursor, match.index)), el('mark', '', match[0]));
                cursor = match.index + match[0].length;
            }
            node.append(document.createTextNode(body.slice(cursor)));
        } else {
            node.textContent = body;
        }
        if (i === hit.para) node.dataset.hit = '1';
        if (pickedPara >= 0 && i >= pickedPara && i <= pickedEnd) node.dataset.picked = '1';
        if (sectionAt(sections, paraIndex.starts[i])?.title === body) node.dataset.head = '1';
        const spot = spotCovering(i);
        if (spot) node.dataset.queued = queuedMark(spot);
        return node;
    }

    function firstVisiblePara() {
        for (const node of parasBox.children) {
            if (node.offsetTop + node.offsetHeight > reader.scrollTop) return Number(node.dataset.para);
        }
        return win.first;
    }

    function updateWhere() {
        if (readerBox.hidden || !paraIndex?.count) return;
        const pos = paraIndex.starts[firstVisiblePara()];
        readerWhere.textContent = `${sectionAt(sections, pos)?.title ?? ''} · 全书 ${percentAt(text.length, pos)}%`;
        buttons['reader-prev'].hidden = win.first <= 0;
        buttons['reader-next'].hidden = win.last >= paraIndex.count;
        if (job && job.readPos !== pos) {
            job.readPos = pos;
            scheduleSave();
        }
    }

    function renderWindow() {
        const nodes = [];
        for (let i = win.first; i < win.last; i++) nodes.push(paraNode(i));
        parasBox.replaceChildren(...nodes);
    }

    function closeReader() {
        readerBox.hidden = true;
        pickBox.hidden = true;
        pickedPara = pickedEnd = -1;
        extending = false;
        hit = { para: -1, words: [] };
        parasBox.replaceChildren();
        if (moving >= 0) {
            moving = -1;
            renderGroupRows();
        }
    }

    /** 打开正文并翻到 pos 所在的那一段。words：搜索命中的词，在那一段里标出来。 */
    function openReader(pos, words = null) {
        if (!paraIndex?.count) return;
        const para = paraAt(paraIndex, pos);
        hit = words ? { para, words } : { para: -1, words: [] };
        win = windowAround(paraIndex, para);
        renderWindow();
        readerBox.hidden = false;
        const node = parasBox.querySelector(`[data-para="${para}"]`);
        // 留出上面两三行：看得见前一段，才知道点中的是哪儿
        reader.scrollTop = Math.max(0, (node?.offsetTop ?? 0) - reader.clientHeight * 0.2);
        updateWhere();
        readerBox.scrollIntoView({ block: 'nearest' });
        refresh();
    }

    /** 往前或往后接一屏。接完把滚动位置按同一段对齐，不然往前翻时正文会跳一下。 */
    function growReader(dir) {
        const next = growWindow(paraIndex, win, dir);
        if (next.first === win.first && next.last === win.last) return;
        const anchor = dir > 0 ? parasBox.lastElementChild : parasBox.firstElementChild;
        const before = anchor?.offsetTop ?? 0;
        if (dir > 0) {
            for (let i = win.last; i < next.last; i++) parasBox.append(paraNode(i));
            for (let i = 0; i < next.dropped; i++) parasBox.firstElementChild?.remove();
        } else {
            const nodes = [];
            for (let i = next.first; i < win.first; i++) nodes.push(paraNode(i));
            parasBox.prepend(...nodes);
            for (let i = 0; i < next.dropped; i++) parasBox.lastElementChild?.remove();
        }
        win = { first: next.first, last: next.last };
        reader.scrollTop += (anchor?.offsetTop ?? 0) - before;
        updateWhere();
    }

    let scrollFrame = 0;
    reader.addEventListener('scroll', () => {
        if (scrollFrame) return;
        scrollFrame = requestAnimationFrame(() => {
            scrollFrame = 0;
            // 快翻到底时自动接上后面的；往前不自动接（接上会把内容往下顶，手一抖就停不下来），用按钮
            if (reader.scrollHeight - reader.scrollTop - reader.clientHeight < 300 && win.last < paraIndex.count) growReader(1);
            else updateWhere();
        });
    });
    buttons['reader-prev'].addEventListener('click', () => growReader(-1));
    buttons['reader-next'].addEventListener('click', () => growReader(1));
    buttons['reader-close'].addEventListener('click', () => {
        closeReader();
        refresh();
    });

    const pickedChars = () => paraIndex.ends[pickedEnd] - paraIndex.starts[pickedPara];

    function replaceLabel() {
        const many = pickedEnd > pickedPara;
        $('[data-pick-label]').textContent = pickReplace.checked ? (many ? '把这几段改成什么' : '把这一段改成什么') : (many ? '在这几段后面写什么' : '在这一段后面写什么');
        $('[data-pick-replace-label]').textContent = many ? '不接在后面，而是把这几段重写' : '不接在后面，而是把这一段重写';
    }

    function showPick() {
        for (const node of parasBox.querySelectorAll('[data-picked]')) delete node.dataset.picked;
        for (const node of parasBox.children) {
            const i = Number(node.dataset.para);
            if (i >= pickedPara && i <= pickedEnd) node.dataset.picked = '1';
        }
        const start = paraIndex.starts[pickedPara];
        const body = paraText(text, paraIndex, pickedPara);
        const existing = spotAt(start);
        const many = pickedEnd > pickedPara;
        pickBox.hidden = false;
        $('[data-pick-where]').textContent = `选中：${sectionAt(sections, start)?.title ?? ''} · 全书 ${percentAt(text.length, start)}% ·「${body.slice(0, 40)}${body.length > 40 ? '…' : ''}」`
            + `${many ? ` 起连着 ${pickedEnd - pickedPara + 1} 段，共 ${pickedChars()} 字` : ''}`;
        if (existing && !existing.del && !existing.fix) {
            pickWant.value = existing.want ?? '';
            pickTarget.value = String(existing.target ?? DEFAULT_TARGET);
            pickReplace.checked = Boolean(existing.replace);
        }
        replaceLabel();
        buttons['pick-run'].textContent = existing?.result && !existing.del ? '重新写这一处' : '写这一处';
        buttons['pick-add'].textContent = existing && !existing.del ? '更新这一处的要求' : '先加进队列';
        buttons['pick-more'].textContent = extending ? '取消连选' : '连着选几段…';
        pickStatus.dataset.tone = '';
        pickStatus.textContent = extending ? '再点正文里的另一段：两段之间的都会选上。' : existing ? '这一段已经在队列里了（见下面第四步）。' : '';
        refresh();
    }

    parasBox.addEventListener('click', event => {
        const node = event.target.closest?.('p[data-para]');
        if (!node || running) return;
        const clicked = Number(node.dataset.para);
        if (moving >= 0) {
            moveRow(clicked);
            return;
        }
        if (extending && pickedPara >= 0) {
            // 往前往后都可以扩：点在选区前面就把开头挪过去
            pickedPara = Math.min(pickedPara, clicked);
            pickedEnd = Math.max(pickedEnd, clicked);
        } else {
            pickedPara = pickedEnd = clicked;
        }
        extending = false;
        showPick();
    });
    pickReplace.addEventListener('change', () => {
        replaceLabel();
        // 「选中的太长」只对重写成立：去掉勾之后这句提醒不能还留着
        if (pickStatus.dataset.tone === 'warn') {
            pickStatus.textContent = '';
            pickStatus.dataset.tone = '';
        }
    });
    buttons['pick-more'].addEventListener('click', () => {
        extending = !extending;
        showPick();
    });

    /** 重写时选中的太长，一次请求写不完。返回要显示的提醒，没问题返回空字符串。 */
    function rangeProblem() {
        if (pickReplace.checked && pickedChars() > RANGE_MAX) {
            return `选中的有 ${pickedChars()} 字，重写一次最多 ${RANGE_MAX} 字左右：少选几段，分几次改。`;
        }
        return '';
    }

    /** 把选中的加进队列（已经在队列里就更新它的要求）。返回那一处。 */
    function queuePicked() {
        const target = Math.max(0, Math.round(Number(pickTarget.value) || 0));
        const fresh = pickedSpot({
            text, index: paraIndex, sections, para: pickedPara, paraEnd: pickedEnd, replace: pickReplace.checked, want: pickWant.value.trim(), target,
        });
        let spot = job.spots.find(other => other.id === fresh.id);
        // 原来是「删掉」或查后文的条目，现在要在这里写：当成新的一处
        if (spot && (spot.del || spot.fix)) {
            job.spots = job.spots.filter(other => other !== spot);
            spot = null;
        }
        if (spot) {
            // 放法变了（接在后面 ↔ 重写，或者选的范围变了），以前写的是按另一种放法排的，不能留着
            if (Boolean(spot.replace) !== fresh.replace || spot.at.end !== fresh.at.end) {
                spot.result = null;
                spot.versions = [];
                spot.status = 'pending';
            }
            Object.assign(spot, { want: fresh.want, target: fresh.target, replace: fresh.replace, at: fresh.at });
        } else {
            spot = fresh;
            job.spots.push(spot);
            job.spots.sort((a, b) => a.pos - b.pos);
        }
        // 字数记成这本书的默认值：一本书里各处要的长短通常差不多
        job.target = target;
        openSpots.add(spot.id);
        return spot;
    }

    function markQueued() {
        for (const node of parasBox.children) {
            const spot = spotCovering(Number(node.dataset.para));
            if (spot) node.dataset.queued = queuedMark(spot);
            else delete node.dataset.queued;
        }
    }

    function showSpot(spot) {
        openSpots.add(spot.id);
        renderQueue();
        queueBox.querySelector(`[data-spot="${spot.id}"]`)?.scrollIntoView({ block: 'nearest' });
    }

    function blockedByRange() {
        const problem = rangeProblem();
        if (!problem) return false;
        pickStatus.textContent = problem;
        pickStatus.dataset.tone = 'warn';
        return true;
    }

    buttons['pick-delete'].addEventListener('click', async () => {
        if (pickedPara < 0 || running) return;
        const existing = spotAt(paraIndex.starts[pickedPara]);
        // 这里已经有写好的内容就不直接盖掉：删除是点了就生效的，误点会把一稿正文弄丢
        if (existing?.result && !existing.del) {
            pickStatus.textContent = '这一段已经有写好的内容了：先在下面第四步把那一处移出队列，再删。';
            pickStatus.dataset.tone = 'warn';
            return;
        }
        if (existing) job.spots = job.spots.filter(other => other !== existing);
        const spot = { ...pickedSpot({ text, index: paraIndex, sections, para: pickedPara, paraEnd: pickedEnd, target: 0 }), del: true, status: 'done' };
        spot.result = { ...deleteResult(text, paraIndex, spot), at: Date.now() };
        job.spots.push(spot);
        job.spots.sort((a, b) => a.pos - b.pos);
        openSpots.add(spot.id);
        await saveJob();
        renderQueue();
        showPick();
        pickStatus.textContent = `记下了：导出时这${pickedEnd > pickedPara ? '几段' : '一段'}（${spot.result.patches[0].removed} 字）会删掉。不想删了，在下面第四步里取消勾选或移出队列。`;
    });

    buttons['pick-add'].addEventListener('click', async () => {
        if (pickedPara < 0 || blockedByRange()) return;
        const spot = queuePicked();
        await saveJob();
        renderQueue();
        showPick();
        pickStatus.textContent = `已加进队列：${spot.sectionTitle}。可以接着翻、接着点别处，都点完了到下面第四步一起生成。`;
    });
    buttons['pick-run'].addEventListener('click', async () => {
        if (pickedPara < 0 || running || blockedByRange()) return;
        const spot = queuePicked();
        await saveJob();
        pickStatus.textContent = '正在写，写完在下面第四步里看。';
        await runSpots([spot]);
        showSpot(spot);
        pickStatus.textContent = spot.result?.patches?.[0]?.edit ? '写好了，在下面第四步里看。' : '这次没写成，原因在下面第四步里。';
    });

    function runFind() {
        const query = findInput.value.trim();
        if (!query || !paraIndex) return;
        const result = searchBook(text, paraIndex, sections, query);
        findList.replaceChildren();
        const row = (label, snippet, onClick) => {
            const button = el('button', 'novel-workflow-hit');
            button.type = 'button';
            button.append(el('span', '', label), el('span', 'novel-workflow-hint', snippet));
            button.addEventListener('click', onClick);
            findList.append(button);
        };
        for (const section of result.chapters.slice(0, 30)) {
            row(`章 · ${section.title}`, `全书 ${percentAt(text.length, section.start)}%`, () => openReader(section.start));
        }
        for (const item of result.hits) {
            row(`${item.title} · ${item.percent}%`, item.snippet, () => openReader(item.pos, result.words));
        }
        findList.hidden = !findList.children.length;
        const parts = [];
        if (result.chapters.length) parts.push(`标题对得上的有 ${result.chapters.length} 章${result.chapters.length > 30 ? '（只列出前 30 章）' : ''}`);
        if (result.total) {
            parts.push(`正文里 ${result.total}${result.capped ? ' 处以上' : ' 处'}${result.hits.length < result.total ? `（只列出前 ${result.hits.length} 处，再加一个词能缩小范围）` : ''}`
                + `${result.fuzzy ? '，是按粘贴的原句找的（标点不一样也算）' : ''}`);
        }
        findStatus.textContent = parts.length
            ? `${parts.join('；')}。点一条到正文里看。`
            : '没找到。换个词试试（两个词是要求同时出现在一段里或相邻几段），或者按百分比跳过去翻。';
    }
    /* ---- 第一屏：想怎么改，一句话 ---- */

    function useSpots() {
        root.querySelector('input[name="nws-mode"][value="spots"]').checked = true;
        syncForm();
        refresh();
    }

    /** 「就在这里改」：翻到那一段、替作者选中，要求先填上那句话，作者改两句就能写 */
    function hereAt(item, words) {
        useSpots();
        openReader(item.pos, words);
        pickedPara = pickedEnd = paraAt(paraIndex, item.pos);
        extending = false;
        if (!pickWant.value.trim()) pickWant.value = routeWant.value.trim();
        showPick();
        pickBox.scrollIntoView({ block: 'nearest' });
    }

    function adviceButton(label, onClick, title = '') {
        const node = el('button', 'menu_button', label);
        node.type = 'button';
        if (title) node.title = title;
        node.addEventListener('click', onClick);
        return node;
    }

    /** 一处命中：章名 · 百分比 + 前后的原文 + 「就在这里改」 */
    function hitRow(item, words, extra = '') {
        const row = el('div', 'novel-workflow-route-hit');
        const where = el('div', 'novel-workflow-route-hit-text');
        where.append(el('b', '', `${item.title ? `${item.title} · ` : ''}全书 ${item.percent}%${extra}`), el('span', 'novel-workflow-hint', item.snippet));
        row.append(where, adviceButton('就在这里改', () => hereAt(item, words)));
        return row;
    }

    /** 关掉这里再转过去：两个弹窗都是模态的，叠着开会把续写弹窗压在下面 */
    async function goFork() {
        if (!onFork || !text || running) return;
        const preset = { title: titleInput.value.trim() || job?.title || '', text, charset: job?.charset ?? '' };
        await saveJob();
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        void onFork(preset);
    }

    function runRoute() {
        routeAdviceBox.replaceChildren();
        routeAdviceBox.hidden = true;
        let words = [...new Set(routeQuery.value.split(/\s+/).filter(Boolean))];
        if (!words.length || !paraIndex) {
            routeStatus.textContent = '先在上面写一句想改什么，或者直接填要搜的词（书里的人名、事件）。';
            return;
        }
        routeAdviceBox.hidden = false;
        const counts = wordCounts(text, words);
        routeStatus.textContent = counts.map(item => `「${item.word}」${item.count}${item.capped ? '+' : ''} 处`).join(' · ');
        // 搜不到的词不拿去要求「同时出现」：不然一个错词就让整个搜索落空
        const found = counts.filter(item => item.count).map(item => item.word);
        if (found.length && found.length < words.length) words = found;
        let result = searchBook(text, paraIndex, sections, words.join(' '));
        // 几个词凑不到同一段（或相邻几段）时，退回最少见的那个词自己找
        if (!result.total && words.length > 1) {
            const rarest = counts.filter(item => item.count).sort((a, b) => a.count - b.count)[0]?.word;
            if (rarest) {
                result = searchBook(text, paraIndex, sections, rarest);
                if (result.total) routeStatus.textContent += `。这几个词没有在同一处一起出现，下面按「${rarest}」找的`;
                words = [rarest];
            }
        }
        const advice = routeAdvice({ sentence: routeWant.value, hits: result.hits, total: result.total, textLength: text.length });
        const box = routeAdviceBox;
        if (advice.reroute) {
            const tip = el('div', 'novel-workflow-callout');
            tip.append(el('span', '', '这句话像是要改后面的走向（结局、谁死谁活、谁赢谁输），原文其余部分不可能一字不动。'
                + (onFork ? '用「从中间改走向」：定一个分岔点，之前的原作做成世界书，之后参考原作重新写。' : '用面板上「续写已有小说」里的「从中间改走向」。')));
            if (onFork) tip.append(adviceButton('去改走向', () => void goFork(), '关掉这里，打开「续写已有小说」，已经选好「从中间改走向」、带上这本书'));
            box.append(tip);
        }
        if (advice.kind === 'none') {
            box.append(el('p', 'novel-workflow-hint', '书里没找到这几个词：换个叫法（别称、关键物件）再找，或者点「补 / 改一处」自己翻正文、按百分比跳。'));
            refresh();
            return;
        }
        if (advice.kind === 'here') {
            box.append(el('p', 'novel-workflow-hint', advice.reroute
                ? `想改的事在这${advice.clusters.length === 1 ? '里' : ' 2 处'}。只是改这一场戏、后面不动的话，点「就在这里改」：`
                : `集中在 ${advice.clusters.length} 处。点「就在这里改」，会翻到那一段、替你选中，要求也填好了：`));
            for (const cluster of advice.clusters) box.append(hitRow(cluster.first, result.words, cluster.hits.length > 1 ? `（这一带 ${cluster.hits.length} 处）` : ''));
            refresh();
            return;
        }
        const many = result.capped || result.total > result.hits.length ? `${result.total} 处以上` : `${result.total} 处`;
        box.append(el('p', 'novel-workflow-hint', `散在全书 ${many}（至少 ${advice.clusters.length} 个地方），不是改一处的事。看你想怎么改：`));
        const ways = el('div', 'novel-workflow-actions');
        ways.append(adviceButton('每一处的同一类场面都补上', () => goScan(), '按词扫描全书，一笔带过的地方成批补'));
        if (words.length >= 2) ways.append(adviceButton('在这些地方推进一条暗线', () => goGroup(words), '几个人好几处一起出现：在这些地方按顺序推进一条线'));
        box.append(ways);
        const list = el('details');
        list.append(el('summary', '', `只改其中一处：列出前 ${Math.min(advice.clusters.length, 12)} 个地方`));
        for (const cluster of advice.clusters.slice(0, 12)) list.append(hitRow(cluster.first, result.words));
        box.append(list);
        refresh();
    }

    function goScan() {
        useSpots();
        const scan = $('[data-scan-box]');
        scan.open = true;
        scan.scrollIntoView({ block: 'nearest' });
    }

    function goGroup(words = []) {
        useSpots();
        const group = $('[data-group-box]');
        group.open = true;
        if (words.length && !groupNames.value.trim()) groupNames.value = words.join(' ');
        if (!groupWant.value.trim()) groupWant.value = routeWant.value.trim();
        syncForm();
        group.scrollIntoView({ block: 'nearest' });
    }

    /** 「帮我找」：填了词直接搜；没填就先让模型从那句话里挑（一次很短的请求），挑出来填进去再搜 */
    async function findRoute() {
        if (routeQuery.value.trim()) {
            runRoute();
            return;
        }
        const sentence = routeWant.value.trim();
        if (!sentence || routing) return;
        routing = true;
        refresh();
        routeStatus.textContent = '正在从这句话里挑要搜的词…';
        try {
            const words = parseRouteWords(await runTask(getContext(), 'spice', { promptId: 'spiceRoute',
                system: ROUTE_WORDS_INSTRUCTIONS, user: sentence, format: '只输出这些词，用空格隔开。' }));
            if (!words.length) {
                routeStatus.textContent = '模型没挑出词：自己在「要搜的词」里填几个书里的人名、事件词，再点「帮我找」。';
                return;
            }
            routeQuery.value = words.join(' ');
            syncForm();
            runRoute();
        } catch (error) {
            routeStatus.textContent = `没挑成（${error.message || error}）：自己在「要搜的词」里填几个书里的人名、事件词，再点「帮我找」。`;
        } finally {
            routing = false;
            refresh();
        }
    }
    buttons['route-find'].addEventListener('click', () => void findRoute());
    buttons['go-one'].addEventListener('click', () => {
        useSpots();
        findInput.focus();
        if (!findInput.value.trim() && routeQuery.value.trim()) findInput.value = routeQuery.value.trim();
        $('[data-spots-box]').scrollIntoView({ block: 'nearest' });
    });
    buttons['go-scan'].addEventListener('click', () => goScan());
    buttons['go-group'].addEventListener('click', () => goGroup());
    buttons['go-fork'].addEventListener('click', () => void goFork());
    buttons.probe.addEventListener('click', async () => {
        if (routing || !paraIndex?.count) return;
        routing = true;
        refresh();
        probeOut.hidden = true;
        probeStatus.dataset.tone = '';
        probeStatus.textContent = '正在试写两百字…';
        try {
            // 原文取选中的那一段（没选就取全书中间）往前一千多字：和正式写时一样带着原文，被拦的情况才像
            const para = pickedPara >= 0 ? pickedEnd : paraAt(paraIndex, Math.floor(text.length / 2));
            const end = paraIndex.ends[para];
            const excerpt = text.slice(Math.max(0, end - 1500), end);
            const want = routeWant.value.trim() || wantInput.value.trim();
            const reply = String(await runTask(getContext(), 'spice', { system: PROBE_INSTRUCTIONS, user: probeRequest({ title: titleInput.value.trim(), want, excerpt }), lead: PROBE_LEAD, reminder: PROBE_REMINDER })).trim();
            probeOut.textContent = reply.slice(0, 600) + (reply.length > 600 ? '…' : '');
            probeOut.hidden = !reply;
            probeStatus.textContent = reply ? `没被拦，写了 ${reply.length} 字（下面是开头）。看看尺度和文风合不合适，再去正式写。` : '模型回了空：可能被悄悄拦了，换个模型或预设再试。';
        } catch (error) {
            const message = error.message || String(error);
            probeStatus.dataset.tone = 'warn';
            probeStatus.textContent = isBlockedError(message)
                ? `被拦了（${message}）：在第二步换一个模型，或者在「预设条目与回复长度」里改预设，再试一次。正式写的时候也会一样被拦。`
                : `试写失败：${message}`;
        } finally {
            routing = false;
            refresh();
        }
    });
    routeQuery.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        void findRoute();
    });

    buttons['find-run'].addEventListener('click', runFind);
    buttons.jump.addEventListener('click', () => {
        if (percentInput.value.trim() === '') return;
        openReader(posAtPercent(text.length, percentInput.value));
    });
    buttons['read-start'].addEventListener('click', () => openReader(0));
    buttons['read-last'].addEventListener('click', () => openReader(job.readPos ?? 0));
    // 酒馆的弹窗会把回车当成「确定」关掉弹窗：在这两个框里回车是想搜、想跳，拦下来自己处理
    for (const [input, run] of [[findInput, runFind], [percentInput, () => buttons.jump.click()]]) {
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            run();
        });
    }

    /* ---- 补丁预览 ---- */

    function patchView(patch, onToggle) {
        const box = el('div', 'novel-workflow-change');
        const head = el('label', 'novel-workflow-change-head');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = Boolean(patch.on);
        // 对不上原文的补丁永远不能勾：refresh 按 locked 判断，不然生成结束时会把它一起解禁
        check.dataset.spotAction = '1';
        if (!patch.edit) check.dataset.locked = '1';
        check.disabled = !patch.edit;
        check.addEventListener('change', () => {
            patch.on = check.checked;
            onToggle();
        });
        const kind = { insert: '插入', replace: '替换', reroute: '改写到结尾', delete: '删掉' }[patch.type] ?? patch.type;
        const size = !patch.edit ? '' : patch.type === 'delete' ? `删掉原文 ${patch.removed} 字`
            : patch.removed ? `换掉原文 ${patch.removed} 字，写成 ${patch.added} 字` : `插入 ${patch.added} 字`;
        head.append(check, el('span', '', `${kind}${size ? ` · ${size}` : ''}`));
        box.append(head);
        if (patch.error) {
            // same：查后文时模型认为这一段不用改，不是出错，不用标黄
            const line = el('div', 'novel-workflow-hint', patch.same ? patch.error : patch.fixed ? `用不了：${patch.error}` : `用不了：${patch.error}。原句：「${patch.anchor || '（空）'}」`);
            if (!patch.same) line.dataset.tone = 'warn';
            box.append(line);
        }
        for (const warn of patch.warn ?? []) {
            const line = el('div', 'novel-workflow-hint', warn);
            line.dataset.tone = 'warn';
            box.append(line);
        }
        if (patch.same) return box;
        const pre = el('pre', 'novel-workflow-diff');
        // 作者点中位置写出来的是一整段正文，要在这里通读：框放高，前面的原文多带一点
        if (patch.fixed) pre.classList.add('novel-workflow-diff-tall');
        if (patch.edit) {
            const { start, end, insert } = patch.edit;
            const removed = text.slice(start, end);
            pre.append(
                document.createTextNode(`……${text.slice(Math.max(0, start - (patch.fixed ? 120 : 80)), start)}`),
                ...(removed ? [el('del', '', removed.length > 300 ? `${removed.slice(0, 150)}……（共 ${removed.length} 字）……${removed.slice(-80)}` : removed)] : []),
                el('ins', '', insert),
                document.createTextNode(`${text.slice(end, end + (patch.fixed ? 160 : 60))}……`),
            );
        } else {
            // 没按格式写的回复照样给作者看开头：是被拒了、是预设带出来的开场白，还是只差一个标记，一眼就知道
            pre.textContent = patch.fixed && patch.content ? `模型回复的开头：\n${patch.content}` : patch.content || '（没有内容）';
        }
        box.append(pre);
        return box;
    }

    /**
     * 「后文有没有提到这件事」：改了一场戏的结果之后，在这一处后面搜还照原来说的段落，逐段加进队列让模型只改对不上的地方。
     * 搜的词和「改了什么」记在这一处上，重画队列、下次打开都还在。
     */
    function followBox(spot) {
        const box = el('details', 'novel-workflow-follow');
        box.open = openFollow.has(spot.id);
        box.addEventListener('toggle', () => {
            if (box.open) openFollow.add(spot.id);
            else openFollow.delete(spot.id);
        });
        box.append(el('summary', '', '后文有没有提到这件事'));
        box.append(el('p', 'novel-workflow-hint', '改了一场戏的结果（比如这场比试他赢了而不是输了），后面常有几处还照原来的在说。在这一处之后搜「人名 输」这样的词，勾上对不上的段落加进队列，模型逐段只改提到这件事的地方，其余照抄。原文里没点名、只是暗示的地方搜不到，也改不到。'));
        spot.follow ??= { words: splitWords(namesInput.value).slice(0, 1).join(' '), what: spot.result?.log ?? '' };
        const words = el('input', 'text_pole');
        words.placeholder = '例：林风 输了';
        words.value = spot.follow.words ?? '';
        const what = el('textarea', 'text_pole');
        what.rows = 2;
        what.placeholder = '例：那场比试改成了林风赢、赵师兄输。';
        what.value = spot.follow.what ?? '';
        for (const field of [words, what]) {
            field.addEventListener('input', () => {
                spot.follow = { words: words.value, what: what.value };
                scheduleSave();
            });
        }
        const wordsLabel = el('label', '', '在这一处之后找 ');
        wordsLabel.append(el('span', 'novel-workflow-hint', '两个词用空格分开，要同时出现'), words);
        const whatLabel = el('label', '', '这里改了什么 ');
        whatLabel.append(el('span', 'novel-workflow-hint', '发给模型，让它知道要对上什么'), what);
        const list = el('div', 'novel-workflow-lookup-list novel-workflow-hits');
        list.hidden = true;
        const status = el('span', 'novel-workflow-hint');
        const chosen = new Set();
        const add = el('button', 'menu_button', '把勾选的加进队列');
        add.type = 'button';
        add.disabled = true;
        const find = el('button', 'menu_button', '找');
        find.type = 'button';
        const runFollow = () => {
            const result = searchBook(text, paraIndex, sections, words.value.trim(), { from: spot.at.end, limit: 50 });
            list.replaceChildren();
            chosen.clear();
            for (const item of result.hits) {
                const start = paraIndex.starts[item.para];
                const queued = Boolean(spotAt(start));
                const row = el('label');
                const check = el('input');
                check.type = 'checkbox';
                check.disabled = queued;
                check.addEventListener('change', () => {
                    if (check.checked) chosen.add(item.para);
                    else chosen.delete(item.para);
                    add.disabled = !chosen.size;
                    add.textContent = chosen.size ? `把勾选的 ${chosen.size} 段加进队列` : '把勾选的加进队列';
                });
                const look = el('button', 'menu_button', '看');
                look.type = 'button';
                look.addEventListener('click', event => {
                    event.preventDefault();
                    openReader(item.pos, result.words);
                    readerBox.scrollIntoView({ block: 'start' });
                });
                row.append(check, el('span', '', `${item.title} · ${item.percent}%${queued ? ' · 已在队列' : ''}`), el('span', 'novel-workflow-hint', item.snippet), look);
                list.append(row);
            }
            list.hidden = !result.hits.length;
            add.disabled = true;
            add.textContent = '把勾选的加进队列';
            status.textContent = result.total
                ? `这一处之后有 ${result.total}${result.capped ? ' 处以上' : ' 处'}${result.hits.length < result.total ? `（只列出前 ${result.hits.length} 处，再加一个词缩小范围）` : ''}。勾上还照原来说的，没勾的不动。`
                : '这一处之后没找到。换个词试试；没点名的暗示搜不到。';
        };
        find.addEventListener('click', runFollow);
        words.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            runFollow();
        });
        add.addEventListener('click', async () => {
            if (!what.value.trim()) {
                status.textContent = '先写一句「这里改了什么」，模型才知道要把后文对成什么样。';
                status.dataset.tone = 'warn';
                return;
            }
            status.dataset.tone = '';
            let added = 0;
            for (const para of chosen) {
                const fresh = fixSpot({ text, index: paraIndex, sections, para, what: what.value });
                if (job.spots.some(other => other.id === fresh.id)) continue;
                job.spots.push(fresh);
                added++;
            }
            job.spots.sort((a, b) => a.pos - b.pos);
            await saveJob();
            renderQueue();
            runStatus.textContent = `加进队列 ${added} 段要对上的后文，点「生成还没写的」逐段改。只改提到这件事的地方；原文里没点名的暗示改不到。`;
        });
        const findRow = el('div', 'novel-workflow-actions');
        findRow.append(find, add, status);
        box.append(wordsLabel, whatLabel, findRow, list);
        return box;
    }

    function renderQueue() {
        queueBox.replaceChildren();
        if (!job) return;
        for (const spot of job.spots) {
            const item = el('details');
            item.dataset.spot = spot.id;
            item.open = openSpots.has(spot.id);
            item.addEventListener('toggle', event => {
                // 里面还套着「后文有没有提到」的折叠块，它的开合事件不算这一处的
                if (event.target !== item) return;
                if (item.open) openSpots.add(spot.id);
                else openSpots.delete(spot.id);
            });
            const mark = { done: '✓', failed: '✗', running: '…', pending: '○' }[spot.status] ?? '○';
            const patches = spot.result?.patches ?? [];
            const usable = patches.filter(patch => patch.edit).length;
            const on = patches.filter(patch => patch.on).length;
            let summaryText = spot.note || (spot.status === 'pending' ? '待生成' : '');
            if (spot.del) {
                summaryText = `${patches[0]?.removed ?? 0} 字${on ? '' : '，没勾（不删）'}`;
            } else if (spot.status === 'done' && spot.at) {
                const written = spot.fix ? (patches[0]?.same ? '不用改' : usable ? `改成 ${patches[0].added} 字${on ? '' : '，没勾'}` : '没改成')
                    : usable ? `写了 ${patches[0].added} 字${on ? '' : '，没勾'}` : '没写成';
                summaryText = `${written}${spot.note ? ' · ⚠ 见说明' : ''}`;
            } else if (spot.status === 'done') {
                summaryText = `${usable} 处改动，勾了 ${on} 处${spot.result.complete ? '' : '（回复可能不完整）'}${spot.note ? ' · ⚠ 重新生成失败' : ''}`;
            }
            // 防剧透：不显示原文，只说在哪、怎么放
            const short = spot.snippet && !job.spoiler ? `「${spot.snippet.slice(0, 24)}…」` : '';
            const members = spot.group ? groupMembers(job.spots, spot.group) : [];
            const how = spot.group ? `暗线 ${members.indexOf(spot) + 1}/${members.length} · ${short ? `${short}之后` : '接在后面写'}`
                : spot.del ? `删掉${short}` : spot.fix ? `后文对上${short}` : spot.replace ? `${spot.elided ? '换掉' : '重写'}${short}` : short ? `${short}之后` : '接在后面写';
            const where = spot.at
                ? `${spot.sectionTitle} · ${percentAt(text.length, spot.pos)}% · ${how}`
                : `${spot.sectionTitle}${short || '（整章）'}`;
            item.append(el('summary', '', `${mark} ${where} · ${summaryText}`));
            if (spot.note && spot.status === 'done') {
                const warn = el('div', 'novel-workflow-hint', spot.note);
                warn.dataset.tone = 'warn';
                item.append(warn);
            }
            if (spot.fix) item.append(el('div', 'novel-workflow-hint', `要对上的改动：${spot.fix}`));
            if (spot.group) {
                const group = groupOf(spot);
                item.append(el('div', 'novel-workflow-hint', `暗线「${(group?.want ?? '').slice(0, 30)}」第 ${members.indexOf(spot) + 1} / ${members.length} 处`));
                const gate = groupGate(job.spots, spot);
                const stale = groupStale(job.spots, spot);
                const notice = gate ? (draftOf(spot) ? `前面第 ${gate.order} 处现在没写成（或者没勾上），这一处是接着它写的：勾上它，或者重写它之后再重写这一处。`
                    : `前面第 ${gate.order} 处还没写成（或者没勾上），这一处要等它。`)
                    : stale.length ? `前面第 ${stale.join('、')} 处在这一处写好之后又重写过，这一处是按旧的写的：要对得上就重新生成这一处。` : '';
                if (notice) {
                    const warn = el('div', 'novel-workflow-hint', notice);
                    warn.dataset.tone = 'warn';
                    item.append(warn);
                }
                const step = el('textarea', 'text_pole');
                step.rows = 2;
                step.value = spot.step ?? '';
                step.addEventListener('input', () => {
                    spot.step = step.value;
                    scheduleSave();
                });
                const stepLabel = el('label', '', '这一处推进到哪一步 ');
                stepLabel.append(el('span', 'novel-workflow-hint', '组里各处写的时候都看得到这张阶段表'), step);
                item.append(stepLabel);
            }
            if (spot.scan) {
                item.append(el('div', 'novel-workflow-hint', `按词扫描找到的${job.spoiler ? '' : `：${scanNote(spot.scan)}${spot.names?.length ? ` · 人物：${spot.names.join('、')}` : ''}`}`));
            }
            if (!spot.del) {
                const want = el('textarea', 'text_pole');
                want.rows = 2;
                want.placeholder = spot.fix || spot.group ? '这一处的补充要求（可不填）' : spot.snippet ? '这一处的补充要求（可不填）' : '整章加料：写清楚加在哪、加什么';
                want.value = spot.want ?? '';
                want.addEventListener('input', () => {
                    spot.want = want.value;
                    scheduleSave();
                });
                const wantLabel = el('label', '', '这一处的要求');
                wantLabel.append(want);
                item.append(wantLabel);
            }
            if (spot.at && !spot.del && !spot.fix) {
                const row = el('div', 'novel-workflow-find');
                const label = el('label', '', '大约 ');
                const target = el('input', 'text_pole novel-workflow-narrow');
                target.type = 'number';
                target.min = '0';
                target.step = '100';
                target.value = String(spot.target ?? DEFAULT_TARGET);
                target.addEventListener('input', () => {
                    spot.target = Math.max(0, Math.round(Number(target.value) || 0));
                    scheduleSave();
                });
                label.append(target, ' 字');
                row.append(label, el('span', 'novel-workflow-hint', '填 0 是不限'));
                item.append(row);
            }
            const actions = el('div', 'novel-workflow-actions');
            const button = (label, onClick) => {
                const node = el('button', 'menu_button', label);
                node.type = 'button';
                node.dataset.spotAction = '1';
                node.addEventListener('click', onClick);
                return node;
            };
            if (!spot.del) actions.append(button(spot.result ? '重新生成这一处' : '只生成这一处', () => void runSpots([spot])));
            if (spot.scan || spot.group) {
                // 扫描出来的位置是一句话，不是整段：只翻过去看，不替作者选中那一段（选中了再点「写这一处」会在同一个地方多出一处）
                actions.append(button('在正文里看', () => {
                    openReader(spot.pos, spot.scan ? [...(spot.scan.words ?? []), ...(spot.scan.skip ?? [])] : splitWords(groupOf(spot)?.names));
                    readerBox.scrollIntoView({ block: 'start' });
                }));
            } else if (spot.at) {
                actions.append(button('在正文里看', () => {
                    openReader(spot.pos);
                    pickedPara = paraAt(paraIndex, spot.at.start);
                    pickedEnd = spot.replace || spot.del ? paraAt(paraIndex, spot.at.end - 1) : pickedPara;
                    extending = false;
                    showPick();
                    readerBox.scrollIntoView({ block: 'start' });
                }));
            }
            actions.append(button('移出队列', async () => {
                job.spots = job.spots.filter(other => other !== spot);
                openSpots.delete(spot.id);
                openFollow.delete(spot.id);
                await saveJob();
                renderQueue();
                if (candidates.length) renderCandidates(0);
                refresh();
            }));
            item.append(actions);
            if (spot.scan?.where === 'replace') {
                // 一笔带过的那句默认换掉（留着「一夜无话」再接一场戏读着是矛盾的）。那句里要是还有别的要紧的话，可以改成留着
                const row = el('div', 'novel-workflow-actions');
                row.append(
                    el('span', 'novel-workflow-hint', spot.replace ? '原文一笔带过的那句会被新内容换掉。' : '原文那句留着，新内容接在它后面。'),
                    button(spot.replace ? '改成留着那句' : '改成换掉那句', async () => {
                        spot.replace = !spot.replace;
                        // 正文不用重写，只是换个放法：拿现在这一版重新落位置
                        if (draftOf(spot)) {
                            if (!spot.versions?.length) addVersion(spot, { content: draftOf(spot), log: spot.result?.log ?? '', complete: true });
                            spot.result = { ...versionResult(text, spot, { style }), at: Date.now() };
                        }
                        await saveJob();
                        renderQueue();
                    }),
                );
                item.append(row);
            }
            const versions = spot.versions?.length ?? 0;
            if (versions > 1) {
                // 每次写成都留一版：重写出来的不一定比上一版好，要能翻回去
                const row = el('div', 'novel-workflow-actions');
                const current = spot.pick ?? versions - 1;
                const go = step => button(step < 0 ? '← 上一版' : '下一版 →', async () => {
                    spot.pick = current + step;
                    spot.result = { ...versionResult(text, spot, { style }), at: Date.now() };
                    await saveJob();
                    renderQueue();
                });
                const prev = go(-1);
                const next = go(1);
                // 到头的按钮要一直灰着：refresh 解禁按钮时只跳过带 locked 标记的
                if (current <= 0) prev.dataset.locked = '1';
                if (current >= versions - 1) next.dataset.locked = '1';
                row.append(el('span', '', `第 ${current + 1} / ${versions} 版`), prev, next, el('span', 'novel-workflow-hint', '导出用的是现在看到的这一版'));
                item.append(row);
            }
            for (const patch of patches) {
                item.append(patchView(patch, () => {
                    scheduleSave();
                    // 暗线里一处勾不勾，决定后面几处能不能写（groupGate）和组里「写下一处」指向哪：整个重画
                    if (spot.group) renderQueue();
                    else {
                        updateMapped();
                        refresh();
                    }
                }));
            }
            if (spot.at && !spot.del && draftOf(spot)) {
                // 不满意时不用从头再抽一次：说哪里不对，带着这一稿让模型改
                const feedback = el('textarea', 'text_pole');
                feedback.rows = 2;
                feedback.placeholder = '例：对白太少；她不会这么主动；结尾收得太急，多写一段。';
                feedback.value = spot.feedback ?? '';
                feedback.addEventListener('input', () => {
                    spot.feedback = feedback.value;
                    scheduleSave();
                });
                const feedbackLabel = el('label', '', '对这一稿的意见');
                feedbackLabel.append(feedback);
                const redoRow = el('div', 'novel-workflow-actions');
                redoRow.append(button('按意见重写', () => void runSpots([spot], { feedback: feedback.value })));
                if (!spot.fix) redoRow.append(button('接着往下写', () => void runSpots([spot], { extend: true })));
                redoRow.append(el('span', 'novel-workflow-hint', spot.fix ? '带着这一稿和意见重改' : '按意见重写：带着这一稿和意见重写。接着往下写：这一稿不动，在它后面再写一段（字数按上面的「大约」）'));
                item.append(feedbackLabel, redoRow);
            }
            if (spot.result?.log) item.append(el('div', 'novel-workflow-hint', `记录：${spot.result.log}`));
            if (spot.at && !spot.del && !spot.fix && draftOf(spot)) item.append(followBox(spot));
            queueBox.append(item);
        }
        if (paraIndex && !readerBox.hidden) markQueued();
        renderGroups();
        updatePlan();
        updateMapped();
        refresh();
    }

    /**
     * 开跑前说清楚要花多少：几处、约几次请求、每次发多少字。
     * 每次发多少字是拿前中后三处真拼一遍请求量出来的平均数（全拼一遍在几百处、几百万字的书上要好几秒）。
     */
    function updatePlan() {
        const pending = job ? job.spots.filter(spot => spot.status !== 'done' && !spot.del) : [];
        if (!pending.length || mode() === 'whole') {
            runPlan.textContent = '';
            return;
        }
        const names = splitWords(namesInput.value);
        const sample = [...new Set([pending[0], pending[Math.floor(pending.length / 2)], pending.at(-1)])];
        const sizes = sample.map(spot => {
            if (!spot.at) return Math.min(MAX_REGION, (sectionAt(sections, spot.pos)?.end ?? 0) - (sectionAt(sections, spot.pos)?.start ?? 0)) + 3000;
            return atRequest({ title: job.title, text, sections, spot, globalWant: job.want, names: [...new Set([...(spot.names ?? []), ...names])], log: '' }).length;
        });
        const each = Math.round(sizes.reduce((sum, size) => sum + size, 0) / sizes.length / 100) * 100;
        runPlan.textContent = pending.length === 1
            ? `还没写的 1 处：发出约 ${wan(each)} 字。`
            : `还没写的 ${pending.length} 处：约 ${pending.length} 次请求（回复被截断、写得太短要自动重写的会多几次），每次发出约 ${wan(each)} 字，合计约 ${wan(each * pending.length)} 字。可以随时暂停，写好的都留着。`;
    }
    namesInput.addEventListener('change', updatePlan);
    wantInput.addEventListener('change', updatePlan);

    function renderWhole() {
        wholeResult.replaceChildren();
        const result = job?.whole.result;
        if (!result) return;
        if (!result.patches.length) wholeResult.append(el('div', 'novel-workflow-hint', '模型没有按格式给出改动，可以重新生成。'));
        for (const patch of result.patches) {
            wholeResult.append(patchView(patch, () => {
                scheduleSave();
                refresh();
            }));
        }
        if (result.log) wholeResult.append(el('div', 'novel-workflow-hint', `记录：${result.log}`));
    }

    /* ---- 生成 ---- */

    /**
     * 发一次请求，回复被截断（没写【完】）就带着已写的末尾接着要，最多 more 次，拼起来再拆。
     */
    async function ask({ system, material, promptId, more, signal, onMore, prose = false, fix = false }) {
        // prose：作者点中位置的那条路，回复是〓正文〓 + 〓记录〓；否则是补丁。fix：查后文，输出格式同 prose，开头和提醒另一套
        const parse = prose ? parseProse : parsePatches;
        const wording = fix ? { format: FIX_FORMAT, lead: FIX_LEAD, reminder: FIX_REMINDER }
            : prose ? { format: AT_FORMAT, lead: AT_LEAD, reminder: AT_REMINDER }
                : { format: SPICE_FORMAT, lead: SPICE_LEAD, reminder: SPICE_REMINDER };
        const send = user => runTask(getContext(), 'spice', {
            promptId, system, user, signal, ...wording,
            markers: prose ? AT_MARKERS : ['〓插入〓', '〓替换〓', '〓改写到结尾〓', '〓记录〓'],
        });
        let raw = await send(material);
        let parsed = parse(raw);
        // 连标记都没有的回复不接着要：那不是被截断，是模型没按格式写，接下去也拆不出正文
        for (let i = 0; i < more && !parsed.complete && !parsed.missing; i++) {
            onMore?.(i + 1);
            raw += await send(continueRequest(material, raw));
            parsed = parse(raw);
        }
        return parsed;
    }

    /**
     * toasts：这次请求期间酒馆弹出的报错提示。走自定义地址、中转站时，抛出来的错误常常只有「Bad Request」，
     * 被拦的真正原因（PROHIBITED_CONTENT 这类）只在提示里，不一起看就认不出是被拦。
     */
    function errorNote(error, toasts = []) {
        const message = error?.message || '生成失败';
        const full = [message, ...toasts].join('\n');
        if (isBlockedError(full)) return { blocked: true, note: `被模型按内容拦下了：换一个模型，或换个预设再试（${full.replace(/\s+/g, ' ').slice(0, 80)}）` };
        if (isGenericError(message)) return { blocked: false, note: `接口只回了「${message.split('：').pop()}」，没说原因：常见是内容被拦，也可能是请求太长。换个模型或预设，再单独重试这一处` };
        return { blocked: false, note: message };
    }

    /** 等 seconds 秒，每秒报一次还剩多久。中途点了暂停返回 false。 */
    async function waitSeconds(seconds, onTick) {
        for (let left = seconds; left > 0; left--) {
            if (stopRequested) return false;
            onTick(left);
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        return !stopRequested;
    }

    /**
     * 写一处，结果记到 spot 上。返回写出来的有什么问题（'' / 'missing' / 'refusal' / 'short'，见 resultTrouble）；请求失败时抛出。
     * 没写成或存疑的自动再写一次：成批跑的时候没人盯着，一处写短了不该等作者回来才发现。
     */
    async function writeSpot(spot, { feedback, extend, names, signal }) {
        const onMore = () => { runStatus.textContent = `${spot.sectionTitle} 的回复被截断了，接着要后半段…`; };
        if (!spot.at) {
            const section = sectionAt(sections, spot.pos);
            const region = regionFor(text, section, spot.pos);
            const material = spotRequest({
                title: job.title, text, sections, spot, region, globalWant: job.want, names, log: logFor(job.spots, spot),
            });
            const parsed = await ask({ system: SPOT_INSTRUCTIONS, material, promptId: 'spice', more: MORE_SPOT, signal, onMore });
            const resolved = resolvePatches(text.slice(region.start, region.end), parsed.patches, { offset: region.start });
            spot.result = { patches: resolved, log: parsed.log, complete: parsed.complete, at: Date.now() };
            if (!resolved.length) spot.note = '模型没有按格式给出改动';
            spot.status = 'done';
            return '';
        }
        const draft = draftOf(spot);
        const extending = extend && Boolean(draft) && !spot.fix;
        // 筛的时候认出的这一处的人物排前面：一本书里各场戏的人不一样，全书通用的那几个名字不一定对得上
        const group = spot.group ? groupOf(spot) : null;
        const own = [...new Set([...(spot.names ?? []), ...splitWords(group?.names), ...names])];
        // 暗线的一处：设定、阶段表和前面几处的记录单独成块（groupBlock），同组的就不再进【已加料记录】，免得一件事说两遍
        const groupText = spot.group ? groupBlock({ group, spots: job.spots, spot, percentOf: pos => percentAt(text.length, pos) }) : '';
        const others = spot.group ? job.spots.filter(other => other.group !== spot.group || other === spot) : job.spots;
        const once = async nudge => {
            const material = atRequest({
                title: job.title, text, sections, spot, globalWant: job.want, names: own, log: logFor(others, spot), group: groupText,
                redo: feedback !== null && draft ? { draft, feedback } : null,
                extend: extending ? { draft } : null,
                nudge,
            });
            const parsed = await ask({
                system: spot.fix ? FIX_INSTRUCTIONS : AT_INSTRUCTIONS, material, promptId: 'spice', more: MORE_SPOT, signal, onMore,
                prose: true, fix: Boolean(spot.fix),
            });
            // 接着写：模型只回新接上的那一段，和已经写好的拼成完整的一稿再落位置
            if (extending && !parsed.missing && parsed.content) parsed.content = `${draft}\n${parsed.content}`;
            return { parsed, result: { ...proseResult(text, spot, parsed, { style }), at: Date.now() } };
        };
        let attempt = await once('');
        let trouble = resultTrouble(attempt.result);
        if (trouble) {
            runStatus.textContent = `${spot.sectionTitle}：${trouble === 'missing' ? '回复里拆不出正文' : trouble === 'short' ? '写得太短' : '读着像是拒绝'}，自动再写一次…`;
            try {
                const second = await once(retryNudge(trouble));
                if (betterResult(attempt.result, second.result) === second.result) attempt = second;
            } catch (error) {
                // 第二次请求失败了：留着第一次的。暂停要照常往外抛
                if (error?.name === ABORT_NAME) throw error;
            }
            trouble = resultTrouble(attempt.result);
        }
        const first = attempt.result.patches[0];
        // 这次没写成、而上一稿是好的：留着上一稿，别拿一份用不了的盖掉它
        if (!first.edit && !first.same && draft) spot.note = `这次没写成，保留上一稿：${first.error}`;
        else {
            // 写成了的记一版（重写出来的不一定比上一版好，要能翻回去）；「不用改」和没写成的不进版本
            if (first.edit) addVersion(spot, attempt.parsed);
            spot.result = attempt.result;
            if (!first.edit && !first.same) spot.note = `没写成：${first.error}。可以重新生成，或者换个模型、预设`;
        }
        // 没写成的记成失败，不记成已生成：「生成还没写的」要能再带上它
        spot.status = !spot.result.patches[0].edit && !spot.result.patches[0].same ? 'failed' : 'done';
        return trouble;
    }

    /**
     * feedback：按意见重写；extend：接着往下写。都只对作者点中位置的那种、而且已经有一稿的才起作用。
     * 「删掉」的条目不用请求模型，传进来也跳过。
     * 成批跑时哪种失败停、哪种跳过，见 spice-batch.js 的 failureKind / countsAsFailure。
     */
    async function runSpots(list, { feedback = null, extend = false } = {}) {
        if (running) return;
        list = list.filter(spot => !spot.del);
        if (!list.length) return;
        syncForm();
        running = true;
        stopRequested = false;
        runStatus.dataset.tone = '';
        refresh();
        const names = splitWords(namesInput.value);
        // 写成了的（写短了、默认没勾的也算：那一处有内容）
        let written = 0;
        // 请求成功、但回复里拆不出正文或读着像拒绝的
        let missed = 0;
        // 请求本身失败的（被拦、网络）
        let failed = 0;
        let troubleInRow = 0;
        let stopNote = '';
        // 暗线里先挂着的：前一处没写成，或者这一组设成每写完一处停一下
        let held = 0;
        let heldWhy = '';
        const wroteGroups = new Set();
        const batch = list.length > 1;
        if (batch) holdAwake();
        try {
            for (const [order, spot] of list.entries()) {
                if (stopRequested) break;
                if (spot.group) {
                    // 后一处是接着前一处写的：前一处没写成（或没勾）就写后面的，等于接着一场不存在的戏写
                    const gate = groupGate(job.spots, spot);
                    const why = gate ? `前面第 ${gate.order} 处还没写成或者没勾上`
                        : batch && groupOf(spot)?.stepwise !== false && wroteGroups.has(spot.group) ? '这一组设成每写完一处停一下' : '';
                    if (why) {
                        // 已经写好的那一处不记说明：说明会当成「重新生成出了问题」显示，等前一处好了也还挂着
                        if (!spot.result) spot.note = gate ? `${why}，这一处先挂着` : `${why}：看过上一处、勾上了，再写这一处`;
                        heldWhy ||= why;
                        held++;
                        continue;
                    }
                }
                spot.status = 'running';
                spot.note = '';
                renderQueue();
                const label = `${spot.sectionTitle}（${order + 1}/${list.length}）`;
                let quota = 0;
                let outcome = '';
                // 限流时等一等再写同一处，所以套一层循环；别的情况只走一遍
                for (;;) {
                    runStatus.textContent = `正在写 ${label}…`;
                    controller = new AbortController();
                    const releaseToasts = captureToasts();
                    try {
                        outcome = await writeSpot(spot, { feedback, extend, names, signal: controller.signal });
                        break;
                    } catch (error) {
                        const toasts = releaseToasts();
                        const paused = () => {
                            spot.status = spot.result ? 'done' : 'pending';
                            spot.note = '已暂停';
                            outcome = 'paused';
                        };
                        if (error?.name === ABORT_NAME) {
                            paused();
                            break;
                        }
                        const fail = failureKind(error?.message, toasts);
                        if (fail.kind === 'quota' && ++quota < QUOTA_STRIKES) {
                            if (await waitSeconds(fail.wait, left => { runStatus.textContent = `接口限流，等 ${left} 秒再写 ${label}…`; })) continue;
                            paused();
                            break;
                        }
                        const note = fail.kind === 'quota' ? `连着 ${quota} 次限流，每次都等过了还是不行，多半是额度用完了：等额度重置，或者换一个模型` : fail.note;
                        // 重新生成失败时保留上一次的结果（状态还是已生成），原因写在这一处的说明里
                        spot.status = spot.result ? 'done' : 'failed';
                        spot.note = spot.result ? `这次重新生成失败，保留上一次的结果：${note}` : note;
                        // 密钥、余额、额度这类换哪一处都一样，立刻停；被拦和别的错误跳过这一处接着写
                        outcome = fail.kind === 'fatal' || fail.kind === 'quota' ? 'stop' : 'error';
                        if (outcome === 'stop') stopNote = `${spot.sectionTitle}：${note.replace(/[。.\s]+$/, '')}。${batch ? '已停下，后面的没有写。' : ''}`;
                        break;
                    } finally {
                        releaseToasts();
                        controller = null;
                    }
                }
                if (spot.group) wroteGroups.add(spot.group);
                await saveJob();
                renderQueue();
                if (outcome === 'paused' || outcome === 'stop') break;
                if (outcome === 'error') failed++;
                else if (countsAsFailure(outcome)) missed++;
                else written++;
                troubleInRow = outcome === 'error' || countsAsFailure(outcome) ? troubleInRow + 1 : 0;
                if (troubleInRow >= STOP_AFTER && order < list.length - 1) {
                    stopNote = `连着 ${STOP_AFTER} 处没写成（展开看各处的原因），已停下：多半是模型或预设的问题，换一个再点「生成还没写的」。`;
                    break;
                }
            }
            const tally = `写成 ${written} 处${held ? `，暗线里 ${held} 处先挂着（${heldWhy}）` : ''}${missed ? `，${missed} 处没写成（回复里拆不出正文，或者读着像拒绝）` : ''}${failed ? `，${failed} 处请求失败（展开看原因，可以单独重试）` : ''}`;
            if (stopNote) runStatus.textContent = batch ? `${stopNote}这一轮${tally}。` : stopNote;
            else runStatus.textContent = `${stopRequested ? '已暂停' : '这一轮写完了'}：${tally}。展开各处核对改动，勾选要的，再导出。`;
            runStatus.dataset.tone = stopNote ? 'warn' : '';
        } finally {
            releaseAwake();
            running = false;
            // 暗线里挂着的几处没走到写的那一步，各自的说明要重画出来；组里「写下一处」的按钮也跟着变
            renderQueue();
        }
    }

    const pendingSpots = () => job.spots.filter(spot => spot.status !== 'done' && !spot.del);
    buttons['run-try'].addEventListener('click', () => void runSpots(pendingSpots().slice(0, TRY_COUNT)));
    buttons.run.addEventListener('click', () => void runSpots(pendingSpots()));
    buttons.pause.addEventListener('click', () => {
        // 正好在写完的那一刻点到：已经没有在跑的了，别把「写完了」的结果盖成「正在暂停」
        if (!running) return;
        stopRequested = true;
        controller?.abort();
        runStatus.textContent = '正在暂停…';
    });

    buttons['whole-run'].addEventListener('click', async () => {
        if (running) return;
        syncForm();
        const want = [job.want, wholeWant.value].map(value => value.trim()).filter(Boolean).join('\n');
        if (!want) {
            wholeStatus.textContent = '请写下这次要加什么。';
            return;
        }
        running = true;
        stopRequested = false;
        refresh();
        controller = new AbortController();
        wholeStatus.textContent = `正在整本发出（${wan(text.length)} 字），回复可能要几分钟…`;
        const releaseToasts = captureToasts();
        try {
            const reroute = rerouteBox.checked;
            const parsed = await ask({
                system: wholeInstructions({ reroute }), material: wholeRequest({ title: job.title, text, want }), promptId: 'spiceWhole',
                more: MORE_WHOLE, signal: controller.signal,
                onMore: n => { wholeStatus.textContent = `回复被截断了，接着要第 ${n + 1} 段…`; },
            });
            const resolved = resolvePatches(text, parsed.patches, { allowReroute: reroute });
            job.whole.result = { patches: resolved, log: parsed.log, complete: parsed.complete, at: Date.now() };
            job.whole.status = 'done';
            await saveJob();
            renderWhole();
            const usable = resolved.filter(patch => patch.edit).length;
            wholeStatus.textContent = `生成了 ${resolved.length} 处改动，${usable} 处在原文里对上了${parsed.complete ? '' : '；回复没写完（接了几次还是被截断），最后一处可能不完整'}。核对后导出。`;
        } catch (error) {
            wholeStatus.textContent = error?.name === ABORT_NAME ? '已中止。' : errorNote(error, releaseToasts()).note;
        } finally {
            releaseToasts();
            controller = null;
            running = false;
            refresh();
        }
    });
    buttons['whole-pause'].addEventListener('click', () => {
        stopRequested = true;
        controller?.abort();
    });

    /* ---- 导出 ---- */

    /** marked：新写的地方前后加可见标记（只有导出整本时用；改动清单和只导出改动里不加） */
    function merged(marked = false) {
        const result = applyEdits(text, marked ? markEdits(jobEdits(job)) : jobEdits(job));
        const lines = changeList(sections, result.applied);
        if (result.skipped.length) lines.push('', `有 ${result.skipped.length} 处改动和别处改到了同一段原文，没有合进去：`, ...changeList(sections, result.skipped));
        return { ...result, lines };
    }

    /** 原书读到百分之几 → 加料版里是百分之几。按现在勾选的改动（和要不要加标记）算，和导出的文件对得上 */
    function updateMapped() {
        const value = Number(readPercent.value);
        if (!job || readPercent.value.trim() === '' || !Number.isFinite(value)) {
            readMapped.textContent = '填上原书的阅读进度，告诉你在加料版里是百分之几（加料版是一本新书，进度不会跟过来）';
            return;
        }
        const edits = markBox.checked ? markEdits(jobEdits(job)) : jobEdits(job);
        readMapped.textContent = `在加料版里是 ${mapPercent(text.length, edits, Math.min(100, Math.max(0, value)))}%（按现在勾选的改动算；导出之后再改勾选要重新算）`;
    }
    readPercent.addEventListener('input', updateMapped);
    markBox.addEventListener('change', () => {
        syncForm();
        updateMapped();
    });

    buttons.export.addEventListener('click', () => {
        const result = merged(markBox.checked);
        download(spicedFileName(job.title), result.text);
        exportStatus.textContent = `已导出：合进 ${result.applied.length} 处改动，${wan(text.length)} 字 → ${wan(result.text.length)} 字${markBox.checked ? `，新写的地方前后带「${MARK_OPEN}」标记` : ''}${result.skipped.length ? `；${result.skipped.length} 处和别处重叠没合进去（见改动清单）` : ''}。`;
        exportStatus.dataset.tone = result.skipped.length ? 'warn' : '';
    });
    buttons['export-changes'].addEventListener('click', () => {
        const result = merged();
        download(spicedFileName(job.title, '加料改动'), changesDoc(text, sections, result.applied, job.title));
        exportStatus.textContent = `已导出 ${result.applied.length} 处改动：每处带章名、全书百分比和前后各一段原文，照百分比能在阅读器里找到原来的位置。`;
        exportStatus.dataset.tone = '';
    });
    buttons['export-list'].addEventListener('click', () => {
        const result = merged();
        download(spicedFileName(job.title, '加料改动清单'), `《${job.title}》加料改动清单\n\n${result.lines.join('\n')}\n`);
    });

    await renderResume();
    refresh();
    await popup.show();
}
