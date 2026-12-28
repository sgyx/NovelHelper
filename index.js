import { installWheelPassThrough } from './wheel.js';
import { doNewChat, METADATA_KEY, assignLorebookToChat, compatibilityProblems, createWorldInfoEntry, hideChatMessageRange, hostName, loadWorldInfo, markMessagesHidden, recentlyWritten, selectedWorldInfo, setWIOriginalDataValue } from './st-api.js';
import {
    STATE_TITLE, activeBook, activeChat, assertNovelBook, assertSameChat, chapterFromHeading, findState, readBook, readSourceBook, sourceBookProblem,
} from './world-state.js';
import { OUTLINE_KEY, assertWritingChat, bindBook, nameCurrentChat } from './book-workflow.js';
import { showUsageDialog, watchMainUsage } from './usage.js';
import { CHIPS_ID, PANEL_ID, buildChipBar, buildPanel } from './panel.js';
import { switchMainProfile } from './llm.js';
import { showBackupDialog } from './backup.js';
import { findOutlineReply, findReplanReply, showGuideDialog, showMainModelDialog, showOutlineDialog, showSettingsDialog } from './dialogs.js';
import { describeMainModel } from './route-picker.js';
import { showFinalizeDialog } from './finalize.js';
import { showClosingDialog } from './closing.js';
import { endingOf, toChineseNumber } from './volume-close.js';
import { hiddenByDisplayRegex, latestChapterReply, loadRegexEngine, messageText } from './textfilter.js';
import { watchBlankReplies } from './blank-reply.js';
import { isChapterInstruction, withTailHook } from './archive-tail.js';
import { showNewBookDialog } from './newbook.js';
import { showReviewDialog } from './review.js';
import { showLookupDialog } from './lookup.js';
import { showOverviewDialog } from './overview.js';
import { createAutopilot, showAutopilotDialog } from './autopilot.js';
import { showExportDialog } from './export-dialog.js';
import { showContinuationDialog, showPlanDialog } from './continuation.js';
import { constantChars } from './lore.js';
import { bookRegistry, finalizeEvery, getLimit, getSettings, lengthCalibrationOn, pluginOn, saveVoiceRecord } from './settings.js';
import { getPromptExtra, withChatExtra } from './prompt-extras.js';
import { applyRules, isLight, mergeMigrated, positionText, readRules, withPlanRules } from './book-rules.js';
import { loreNames, showBookRulesDialog } from './book-rules-dialog.js';
import { readThreads, withPlanThreads } from './threads.js';
import { draftInjection, readRevision } from './draft.js';
import { ensureInjections } from './prompt-guard.js';
import { askAdaptSource, showDraftDialog } from './draft-dialog.js';
import { askChoice } from './choice-dialog.js';
import { keepChoices, redoChoices, sourceChoices, startChoices } from './entry-choices.js';
import { showSpiceDialog } from './spice-dialog.js';
import { BATCH_SIZE, batchPrompt, lightStage, markDoneTarget, readLooks } from './light.js';
import { assertFreshChat, showLightBookDialog, showLooksDialog, showMarkDoneDialog, showTidyDialog, showUpgradeDialog } from './light-dialogs.js';
import { showSourceUpdateDialog, showWorldbookCheckDialog } from './wb-check-dialog.js';
import { applyInPlace, applySourceUpdate, discussionContext, protectKeyEntries, readFromBook } from './wb-check.js';
import { showThreadsDialog } from './threads-dialog.js';
import { baseBookName } from './backup-data.js';
import { cardWords, compressPrompt, countChars, expandPrompt, lengthCheck, wordRange } from './wordcount.js';
import {
    DISCARDED_FLAG, INJECT_KEY, SCAN_INJECT_KEY, VOICE_INJECT_KEY, VOLUME_KEY, applyInjection, chapterLabel, chapterTexts, emptyVolume, leadingChapter, nextCard, progressThrough, readVolume, replanPrompt, setThreads, setWriteRules, unfinalized, withChapterHeading, withLengthSamples, writeVolume,
} from './volume.js';
import { activeFactor, needsRewrite, raiseFactor, readCalibration, toldWords } from './length-calibration.js';
import { snapshotName, strayBookLabel, supersededBy, volumeEndLabel, volumeEndNumbers } from './history.js';
import { bookNames, findVolumeEnd, saveBookData, saveSnapshot, shownBookNames } from './snapshot.js';
import { volumeReviews } from './rewind.js';
import { showRollbackDialog } from './rollback.js';
import { showRewriteDialog, showRewriteMergeDialog } from './rewrite.js';
import { showCleanupDialog } from './cleanup-dialog.js';
import { latestSummary } from './voice.js';
import { calibrationDraft, chatChapters, pickCalibrationChapters, showSpeechDialog, showVoiceHub, showVoiceMergeDialog, showVoiceRefDialog, showVoiceStart, voiceRulesNote } from './voice-dialog.js';
import { showPlanExtendDialog } from './plan-dialog.js';
import { outlineHasVolume, outlineVolumeRough, planInjection } from './planning.js';
import { PLAN_PROMPT_SETS, firstBlank, promptSetFor } from './plan-prompts.js';
import { parseFillForm } from './fill-form.js';
import { showFillDialog } from './fill-dialog.js';

// 规划讨论对话专用的注入：总纲和退役名单。和本卷大纲分开一个键，互不覆盖。
const PLAN_INJECT_KEY = 'novel-writing-workflow-plan';
// 导入大纲的讨论对话：底稿每次请求都带上（draft.js 的 draftInjection）
const DRAFT_INJECT_KEY = 'novel-writing-workflow-draft';
// 用现成世界书开书（剧情模式）的讨论对话：原书设定按需带上，见 wb-check.js 的 discussionContext
const WB_INJECT_KEY = 'novel-writing-workflow-worldbook';
// missing：原书读不到（被改名、删除，或者是空的）。酒馆读不存在的世界书不报错，给一本空书
let fromBookCache = { name: '', data: null, missing: false, problem: null, error: null };

/** 最近几条讨论消息（找讨论里提到了哪些条目用） */
function recentDiscussion(context, count = 6) {
    const texts = [];
    for (let i = context.chat.length - 1; i >= 0 && texts.length < count; i--) {
        const message = context.chat[i];
        if (message.is_system) continue;
        const text = messageText(context, message);
        if (text) texts.push(text);
    }
    // 输入框里还没发出去的那句也算：MESSAGE_SENT 之前点重新生成时它不在聊天记录里
    texts.push(String(document.getElementById('send_textarea')?.value ?? ''));
    return texts.join('\n');
}

/** 导入大纲的讨论对话要带的底稿；建好书之后不带（内容都进了世界书，再带就是重复发一遍） */
function draftPrompt(context, volume = readVolume(context)) {
    return volume.draft && !context.chatMetadata?.[METADATA_KEY] ? draftInjection(volume.draft) : '';
}

/** 设定资料只在建书之前带：建好之后条目都进了作品世界书，酒馆自己会按关键词调出 */
function applyFromBookInjection(context, volume) {
    const state = readFromBook(volume.fromBook);
    const live = pluginOn(context) && state && !context.chatMetadata?.[METADATA_KEY] && volume.role !== 'discussion' && fromBookCache.name === state.source && fromBookCache.data;
    context.setExtensionPrompt(WB_INJECT_KEY, live ? discussionContext(fromBookCache.data, state, recentDiscussion(context)) : '', 0, 0, false, 0);
}

// 章与章的交接：模型写新章开头习惯先「铺一下」，上一章停在动作中间（手已经搭上去）时，
// 新章就会回退重写或先插几句寒暄、拿杯子这类小动作再接上，读着像镜头被打断。
// 只约束「没写完的动作先接住」和事实连续，不禁止换场景、换视角、跳时间：那是正常写法。
// 不点名具体动作：点了名模型反而容易想到它，或者理解成全章都不许写这类动作。
// 章节卡的「承接」是排纲时预先写的，和上一章实际写出的结尾可能对不上，这时以实际结尾为准。
// 只加在写本章（和滑动重新生成，用的是同一条指令）；修改、压缩、扩写时聊天里最近一条是本章旧稿，
// 加了会被当成「上一章」接着往下写。
// 1.27.3：旧版第一句是「开头先接住上一章的结尾」，模型把它读成接住上一章最后那个画面。
// 《铁与玫瑰》第 4 卷 50 章里约一半是这样开头的：上一章扔掉报纸，下一章从废纸篓写起；上一章上车，下一章写车开在路上。
// 所以写明「接事情，不接画面」，并把上一章已经收住的情况单独说清楚。「离场、路上、回到住处」是场景类型，
// 不是某个具体小动作，不违反上面「不点名具体动作」的考虑。
const CARRY_RULE = '开头接住上一章的事情，不是接住上一章最后那个画面：上一章停在动作或对话中间的，从下一步直接写下去，不回退重写已写过的部分；上一章已经收住的（人已离开、事已办完），这一章直接写下一件要紧的事，不再写离场、路上和回到住处。不用和情节无关的小动作、寒暄或环境描写起头；这个场景写完后可以换场景、视角或跳时间（章节卡或本章补充另有安排的照办）。时间、人物位置和事件进展以上一章实际写出的为准，章节卡的「承接」和它对不上时以实际结尾为准。';
// 必须写在 templates 前面：templates 初始化时就调用 chapterTemplate，晚声明会在加载时报错（暂时性死区）。

const templates = {
    // 调整必须写明优先于总纲：开卷时想改本卷剧情，总纲里本卷的旧计划还在，
    // 只说「总纲没有本卷时听调整」的话，两边冲突时模型会各取一半。
    // 先写【本卷安排】再排卡：直接逐章排的话，模型会用最少的章数把主线节点走完，支线和配角戏没有位置。
    // 先定章数、主线节点个数和每条支线落在哪几章，主线节点之间剩下的章节就只能拿支线去填
    '开卷排纲': `${OUTLINE_KEY}
参考世界书里的总纲、已定稿事实和下方补充资料，为指定卷制定分章大纲。前卷留下的必要事项安排到具体章节；本卷不处理的写进【暂留】。
【本卷主线或调整】是作者最新的决定，优先于总纲：和总纲里本卷的计划冲突时按调整来，被调整掉的安排不要再排进章节卡；调整没提到的部分照总纲。总纲里没有本卷计划时，以【本卷主线或调整】为准。除非总纲或【本卷主线或调整】明确写着本卷是全书结局，不要收束全部主线。
先定篇幅再排章：章数按【本卷章数】，没填时按总纲里本卷的分量和本书节奏自己定。主线节点只排本卷真正要发生的事，不要为了推进把后面卷的事提前做掉。主线节点之间的章节，安排总纲里本卷的支线、配角戏、人物关系的推进和日常；每条支线在本卷有起有落，不要连续很多章只推主线。这些章节也要有具体事件和变化，不是过场。
篇幅随戏剧分量安排：「字数」写全章目标字数；「重场」逐个写出重场并标注约多少字，重场加上过场大致等于全章字数。
严格按下面的格式输出全卷，不要改字段名，不要用表格，每章之间空一行：
【本卷目标】一两句话
【本卷写法】写这一卷正文时要一直注意的写法（视角安排、哪条线详写哪条略写、年代细节等），从总纲里本卷的「写法」和作者的要求里摘，没有就写「无」
【本卷安排】先写一行「共N章，主线节点M个」，再每条一行：主线节点分别在第几章；每条支线、配角线从哪一步走到哪一步、落在哪几章。每行以线名开头，例如「主线：……（第3、9章）」
【暂留】本卷不处理的前卷事项，没有就写「无」
第1章｜章名
承接｜
必达｜
重场｜
字数｜
收章｜
线索｜本章推进哪几条支线或配角线、各推进到哪一步（有【故事线】时用里面的线名），只推主线就写「无」

【卷号】

【本卷章数】

【本卷主线或调整】

【上卷结尾或补充资料】`,
    '写本章': chapterTemplate('章号｜\n承接｜\n必达｜\n重场｜\n字数｜\n收章｜'),
};

/**
 * 有本卷大纲时的写本章指令。章节卡不再抄进输入框：插件已经把它注入到提示词里（【本卷大纲·写作进度】），
 * 输入框里再放一份的话，用户改了输入框里那份，模型就会同时看到两张不一样的卡。
 * 临时调整写在「本章补充」里，并说明它优先于章节卡。
 */
function chapterInstruction(volume, card) {
    // 有目标字数时在指令里再说一遍上下限：注入的【篇幅】可能被预设里靠后的条目压住，
    // 输入框这条是离生成点最近的位置。没有目标字数时保留原来的「篇幅优先给重场」。
    // 字数按校准打过折扣（length-calibration.js），和注入的章节卡、【篇幅】是同一个数
    const words = toldWords(cardWords(card), activeFactor(volume, lengthCalibrationOn(getContext())));
    const { low, high } = words ? wordRange(words) : {};
    const length = words
        ? `全章约${words}字（${low}～${high}字），重场写足，篇幅按【篇幅】要求，收章点之后不再往下写。`
        : '过场略写，篇幅优先给重场，遵守收章点。';
    // 作者在设置里加的「写本章」附加要求：自动写本卷也走这个函数，两边一致
    return withChatExtra(`按【本卷大纲·写作进度】里的当前章节卡写${chapterLabel(volume, card)}。按因果顺序完成必达事件，核对角色知情、道具去向和前文状态。${CARRY_RULE}${length}第一行写章号与章名作为标题，之后只输出正文。

【本章补充或调整】（可选；和章节卡冲突时以这里为准）
`, getPromptExtra(getContext(), 'writeChapter'));
}

// 正文第一行要求写章号标题：「定稿归档」和面板的下一步都靠它认出这条回复是第几章。
// 没有本卷大纲时用这个：章节卡只能由用户自己填在输入框里。
function chapterTemplate(card) {
    return `按下面的章节卡写正文。按因果顺序完成必达事件，核对角色知情、道具去向和前文状态。${CARRY_RULE}过场略写，篇幅优先给重场；填了字数的，全章控制在字数上下一成以内，收章点之后不再往下写。第一行写章号与章名作为标题，之后只输出正文。

【章节卡】
${card}`;
}

const notice = (message, level = 'info') => globalThis.toastr?.[level]?.(message, '小说写作助手', { escapeHtml: true });
const getContext = () => globalThis.SillyTavern.getContext();
let archiveOpen = false;
let nextVolumePending = false;
let newBookOpen = false;
let panel = null;
// 输入框上方的快捷按钮（panel.js 的 buildChipBar），和面板共用同一套 handlers
let chips = null;
let panelHandlers = null;
// 输入框左边的定稿图标
const ARCHIVE_BUTTON_ID = 'novel-workflow-archive-button';
let statusToken = 0;
// 注入里的本书正文要求属于哪本书（主书名）；换书时先撤掉，读到新书的再补上
let writeRulesBook = '';
// 注入里的故事线属于哪本书（对话绑的书名，重写时是工作副本）；换书时先撤掉
let threadsBook = '';
// 这本书是不是轻量模式（book-rules.js 的模式）。存书名：换了书先当剧情模式，读到新书的设置再改
let lightBook = '';
// 自动写本卷（autopilot.js）。跑着的时候，手动插指令、定稿、审稿都先拦住：两边同时往这个对话里发消息、写世界书会互相打乱
let autopilot = null;
const autopilotBusy = () => {
    if (!autopilot?.isRunning()) return false;
    notice('自动写作正在运行，先在「自动写本卷」里停止再手动操作。', 'warning');
    return true;
};

// 面板顶部的「绑的是哪本书、归档到第几章、本卷写到哪」加一个按进度变化的「下一步」。
// 按钮做什么都依赖这几件事，不显示出来的话，用户只能点了才发现绑错了书或进度不对。
let stateCache = { chatId: null, book: '', bookTone: 'muted', state: '—', stateTone: 'muted' };

/**
 * 这个对话还能不能接着写。回退过的旧对话、被重写合并作废的旧卷、放弃了的重写，都只能看：
 * 在里面定稿或收卷，会把旧剧情写回已经换了版本的世界书。
 */
/**
 * 第一卷定稿到第 3～5 章时提醒一次可以校准文风（只对填了文风的书）：讨论里没有正文，口吻要对着写出来的几章才调得准。
 * 只弹一条提示、不开弹窗：自动写本卷在跑时也不打断它。提醒过就记在这本书的全局记录里，不再弹。
 */
function maybeVoiceHint(context, book, rules, volume) {
    if (!book || !rules?.voice || volume.role || volume.light || volume.volume !== 1) return;
    if (volume.archivedThrough < 3 || volume.archivedThrough > 5) return;
    if (bookRegistry(context, book).voice.hinted) return;
    saveVoiceRecord(context, book, { hinted: true });
    notice(`第一卷已经定稿到第 ${volume.archivedThrough} 章，可以校准文风了：在这个对话里点面板「本书设置」→「文风对话」→「校准文风」，对着写出来的几章调。不想调就不用管，这条只提醒一次。`, 'info');
}

/** 文风对话里的消息，按 voice.js 的 latestSummary 要的格式：取页面上看到的正文，隐藏的消息标出来 */
function voiceMessages(context) {
    return (context.chat ?? []).map((message, index) => ({ text: messageText(context, message, index), user: Boolean(message.is_user), hidden: Boolean(message.is_system) }));
}

/** 文风对话的「下一步」：还没有小结就引去参照小说和规划提示词，有了就整合 */
function voiceNext(context) {
    if (latestSummary(voiceMessages(context))) {
        return { label: '整合进世界书', desc: '把最后一份【文风小结】和现在的文风对比，检查一遍，确认后写进本书设置的【文风】', icon: 'fa-feather', action: openVoiceMerge };
    }
    return { label: '参照小说', desc: '可选：导入想参照的小说，看统计、挑样段插进对话让模型读。输入框上方「规划提示词」里有定文风的几步，定下来后用「文风小结」整理', icon: 'fa-feather', action: openVoiceRef };
}

function blockedReason(context, book, volume) {
    if (volume.rolledBack) return `本对话已回退到第 ${volume.rolledBack.toChapter} 章，在分支对话里接着写（聊天列表里名字带「Branch」的那个），这里只留作参考`;
    if (volume.rewrite?.abandoned) return '这次重写已经放弃，这个对话只留作参考';
    const merge = book ? supersededBy(bookRegistry(context, book.name), volume) : null;
    if (merge) return `第 ${merge.from} 卷${merge.to === null ? '起' : ''}已经重写并合并，这个对话是旧版，只留作参考`;
    return '';
}

function assertWritable(context, volume = readVolume(context)) {
    const reason = blockedReason(context, activeBook(context), volume);
    if (reason) throw new Error(`${reason}。`);
}

/** 「开续写卷」说明里章号从哪编：原作每卷重编章号时新卷从第 1 章编（见 continuation.js 创建并绑定） */
function chapterFrom(continuation) {
    return continuation.renumbered ? '原作每卷重编章号，新的一卷从第 1 章编' : `章号从第 ${(continuation.lastChapter ?? 0) + 1} 章起`;
}

function describeVolume(context, book, volume) {
    const blocked = blockedReason(context, book, volume);
    if (blocked) return { volume: blocked, volumeTone: 'warn' };
    if (volume.styleChat) return { volume: '文风对话（不写正文；定好后用「文风小结」整理，再「整合进世界书」）', volumeTone: 'muted' };
    if (volume.role === 'discussion' && volume.continuation?.kind === 'plan') {
        const reused = Number.isInteger(volume.continuation.planFrom);
        return { volume: `规划讨论对话（${reused ? '接着前面的讨论，' : ''}已写到第 ${volume.continuation.lastVolume} 卷，新卷在新对话里写）`, volumeTone: 'muted' };
    }
    if (volume.role === 'discussion' && volume.continuation?.kind === 'adapt') {
        return { volume: `改写讨论对话（原作保留到「${volume.continuation.lastChapterTitle || `第${volume.continuation.lastChapter}章`}」，之后按改写的大纲写；各卷在新对话里写）`, volumeTone: 'muted' };
    }
    if (volume.role === 'discussion' && volume.continuation) {
        return { volume: `续写讨论对话（原作写到${volume.continuation.lastChapterTitle || '结尾'}，续写各卷在新对话里写）`, volumeTone: 'muted' };
    }
    if (volume.borrowed) {
        const from = `借《${volume.borrowed.title || '原作'}》的设定`;
        return { volume: volume.role === 'discussion' ? `开书讨论对话（${from}，各卷在新对话里写）` : `借设定开新书的讨论（${from}，定下来后点「新建小说世界书」）`, volumeTone: 'muted' };
    }
    if (volume.fromBook && volume.role !== 'discussion') {
        if (fromBookCache.name === volume.fromBook.source && fromBookCache.missing) {
            const { text, fix } = sourceBookProblem(volume.fromBook.source, fromBookCache.problem, fromBookCache.error);
            return { volume: `${text}。原书设定现在没有附在请求里，建书也建不出来；${fix}`, volumeTone: 'warn' };
        }
        return { volume: `在《${volume.fromBook.source}》的设定上开书：在这里聊故事，聊定了点「新建小说世界书」`, volumeTone: 'muted' };
    }
    if (volume.draft && volume.role !== 'discussion') {
        const revision = readRevision(volume.draft);
        const size = [...(revision?.text ?? volume.draft.text)].length;
        if (volume.draft.adapt) {
            return { volume: `改写《${volume.draft.adapt.title || volume.draft.title || '原作'}》：原作大纲已存进对话（约 ${size} 字${revision ? '，已落过修改' : ''}），讨论时每次都带上。在这里聊怎么改，定了点「新建小说世界书」`, volumeTone: 'muted' };
        }
        return { volume: `导入了大纲底稿${volume.draft.title ? `《${volume.draft.title}》` : ''}（约 ${size} 字${revision ? '，已落过修改，讨论时带改后的版本' : ''}）：要改的地方在这里讨论，定了点「新建小说世界书」`, volumeTone: 'muted' };
    }
    if (volume.role === 'discussion') return { volume: '开书讨论对话（各卷在新对话里写）', volumeTone: 'muted' };
    if (volume.light && !volume.cards.length) return { volume: `第${volume.volume ?? 1}段 · 还没排章节，先「排一批」`, volumeTone: 'muted' };
    // 还没有书的对话谈不上本卷进度：给「—」，面板会把这一行收起来（panel.js 的 syncRows）
    if (!volume.cards.length) return { volume: inBook(context, volume) ? '未保存本卷大纲' : '—', volumeTone: 'muted' };
    const card = nextCard(volume);
    const total = volume.cards.length;
    // 按本卷大纲里的章数算进度：续写卷的章号接着原作（比如 321～340），不能拿章号当分母
    const done = volume.cards.filter(item => item.number <= volume.archivedThrough).length;
    const prefix = `${volume.rewrite ? '重写 · ' : ''}${volume.volume ? `第${volume.volume}${volume.light ? '段' : '卷'} · ` : ''}`;
    const waiting = !volume.light && unfinalized(volume);
    const waitingNote = waiting ? ` · 第${rangeLabel(waiting.from, waiting.to)}章写完待定稿` : '';
    if (!card && !waiting) return { volume: `${prefix}${total} 章已全部定稿${volume.closed ? ' · 已收卷' : ' · 待收卷'}`, volumeTone: 'ok' };
    if (!card) return { volume: `${prefix}已定稿 ${done}/${total} 章${waitingNote}`, volumeTone: 'ok' };
    return { volume: `${prefix}已定稿 ${done}/${total} 章${waitingNote} · 下一章：第${card.number}章${card.title ? ` ${card.title}` : ''}`, volumeTone: 'ok' };
}

/** 第一次调用时才算、之后都给同一个结果（一次刷新里几处都要「最近一章」时只扫一遍对话） */
function onceValue(compute) {
    let done = false;
    let value;
    return () => {
        if (!done) {
            value = compute();
            done = true;
        }
        return value;
    };
}

/**
 * 最近一章正文的字数，和章节卡的目标比。差太多时给「压缩」或「扩写」按钮；
 * 已定稿的章节只显示字数，不再给按钮（压缩后得重新定稿，容易把进度弄乱）。
 */
function describeLength(context, volume, latest = () => latestChapterReply(context)) {
    if (volume.role === 'discussion' || volume.borrowed) return { length: '—', lengthTone: 'muted' };
    // 和小说无关的对话（没绑作品书、也没有章节卡）不找章：找不到章节回复时要一直扫到对话开头，
    // 每条消息都过一遍正文清理，几十 MB 的角色扮演对话里每收一条消息就卡一下。这类对话本来也没有压缩、扩写按钮
    if (!context.chatMetadata?.[METADATA_KEY] && !volume.cards.length) return { length: '—', lengthTone: 'muted' };
    const reply = latest();
    if (!reply) return { length: '还没有本卷正文', lengthTone: 'muted' };
    const card = volume.cards.find(item => item.number === reply.number);
    const words = cardWords(card);
    const count = countChars(reply.text);
    const check = lengthCheck(count, words);
    const label = `第${reply.number}章`;
    // 打了折扣时说一声：作者看到「目标 3500」、输入框里却写「约2100字」，不说会以为插件填错了
    const told = toldWords(words, activeFactor(volume, lengthCalibrationOn(context)));
    const toldNote = words && told !== words ? `，写作时按约 ${told} 字提示` : '';
    const length = words ? `${label} ${count} 字 / 目标 ${words}（${check.note}${toldNote}）` : `${label} ${count} 字（${check.note}）`;
    const finalized = reply.number <= volume.archivedThrough;
    // 多了给压缩、少了给扩写；已定稿的不给（改了正文得重新定稿，容易把进度弄乱）
    const name = card ? chapterLabel(volume, card) : label;
    // 打着字数折扣还写短了：按作者定的规则撤掉折扣重写，比扩写更对路（扩写只能在现有情节里加厚）。
    // 只给还没记为写完的下一章：记为写完之后 nextCard 已经往后走，插进去的会是下一章的指令
    const rewrite = !finalized && card && card === nextCard(volume) && lengthCalibrationOn(context) && needsRewrite(readCalibration(volume), count, words);
    const fix = finalized ? null
        : rewrite ? { label: '调高字数比例并重写本章', run: () => rewriteShortChapter(card, reply.index) }
            : check.over ? { label: '压缩到目标字数', run: () => insertMain(compressPrompt(name, count, words)) }
            : check.under ? { label: '扩写到目标字数', run: () => insertMain(expandPrompt(name, count, words)) }
                : null;
    // 输入框上方的字数按钮地方小，只放数字
    const lengthShort = words ? `${count}/${words}字` : `${count}字`;
    return { length: finalized ? `${length} · 已定稿` : length, lengthShort, lengthTone: rewrite ? 'warn' : check.tone, lengthAction: fix?.run ?? null, lengthActionLabel: fix?.label ?? '' };
}

/** 作者在这个对话里发过消息没有（开场白、隐藏的不算）：决定没建书时先引去选开法，还是去整理讨论 */
function hasTalked(context) {
    return Boolean(context.chat?.some(message => message.is_user && !message.is_system));
}

function computeNext(context, book, volume, { noNextPlan = false, roughNext = null, written = 0, latest = () => latestChapterReply(context) } = {}) {
    // 只有角色主世界书、本对话又没有任何进度时，多半是新开的讨论对话：
    // 写作角色的主世界书通常是跨书共用的写作规范，不该把人引去直接排纲。
    const onlyCharacterBook = book && !context.chatMetadata?.[METADATA_KEY] && !volume.cards.length && !volume.role;
    if ((!book || onlyCharacterBook) && volume.fromBook) {
        return { label: '新建小说世界书', desc: `原书《${volume.fromBook.source}》的设定已经接上：先在对话里聊这本书讲什么故事（输入框上方「规划提示词」有专门的几步），聊定了点这里，只补总纲、本书设置、故事线和新人物，原书设定原样复制`, icon: 'fa-book-medical', action: openNewBook };
    }
    if ((!book || onlyCharacterBook) && volume.draft?.adapt) {
        return { label: '新建小说世界书', desc: '原作大纲已经存进对话：先在这里和 AI 聊想怎么改写（输入框上方「规划提示词」有改写专用的几步，从头改还是保留原作前面一段也在这里定），定了点这里，把修改落到大纲上再建世界书', icon: 'fa-book-medical', action: openNewBook };
    }
    if ((!book || onlyCharacterBook) && volume.draft) {
        return { label: '新建小说世界书', desc: '大纲已经导入：要改的地方先在对话里说（输入框上方「规划提示词」里有导入大纲专用的几步），定了点这里，按底稿建世界书', icon: 'fa-book-medical', action: openNewBook };
    }
    if (!book || onlyCharacterBook) {
        // 一句话都没聊就提示「新建小说世界书」，第一次用的人不知道这是什么、点进去也没东西可整理：先让他选从哪开始
        if (!volume.borrowed && !hasTalked(context)) {
            return { label: '开新书', desc: '第一次用从这里开始：选一种开法，插件一步步带着走。想续写或改写别人的小说，点下面的「从别人的小说开始」', icon: 'fa-book-medical', action: openStart };
        }
        return { label: '新建小说世界书', desc: '先在这里和 AI 聊想写什么（输入框上方「规划提示词」可以一步步引导），聊定了点这里，把聊好的内容整理成这本书的资料。已经有大纲、有现成世界书的，点下面的「开新书」选', icon: 'fa-book-medical', action: openNewBook };
    }
    const blocked = blockedReason(context, book, volume);
    if (blocked) return { label: '这个对话只留作参考', desc: blocked, icon: 'fa-lock' };
    // 文风对话的 role 也是 discussion：不先判的话会落到下面「开第一卷」「规划后续卷」那几支
    if (volume.styleChat) return voiceNext(context);
    if (isLightChat(context) && volume.role !== 'discussion') return lightNext(context, volume, latest);
    // 讨论对话之后又写完了新的卷（世界书里有更靠后的卷回顾）：原来的「开第一卷 / 开续写卷 / 开第N卷」已经过时，
    // 点了会重复开卷，改成提示在这里接着规划后续卷
    // 还没整理完的讨论（续写方向、规划）不打断：先让作者把这一轮整理完
    const pending = volume.continuation && !volume.continuation.planned;
    if (volume.role === 'discussion' && !pending && written > (volume.continuation?.lastVolume ?? 0)) {
        return { label: '规划后续卷', desc: `这本书已经写到第 ${written} 卷：在这个对话里接着讨论后面几卷怎么写（前面的讨论只作参考），再整理进总纲`, icon: 'fa-map', action: openPlanNext };
    }
    if (volume.role === 'discussion' && volume.continuation?.kind === 'plan') {
        const next = volume.continuation.lastVolume + 1;
        if (!volume.continuation.planned) {
            return { label: '整理进总纲', desc: `先在这里和 AI 讨论第 ${next} 卷往后怎么写，再点这里写进全书总纲（也会补新人物条目、恢复回归的退役条目）；在别处写好了后续卷大纲的，点这里选「导入写好的后续卷大纲」，原文写进总纲`, icon: 'fa-compass', action: openPlanExtend };
        }
        return { label: `开第${next}卷`, desc: '新开一个对话写新卷，沿用同一本世界书，带上上一卷结尾原文', icon: 'fa-book-open', action: openContinuationVolume };
    }
    // 改写原作保留了前面一段原文：总纲建书时已经写好（planned），卷号从 1、章号接着保留的那一章往下编
    if (volume.role === 'discussion' && volume.continuation?.kind === 'adapt') {
        return { label: '开第一卷', desc: `新开一个对话写改写部分：原作保留到「${volume.continuation.lastChapterTitle || `第${volume.continuation.lastChapter}章`}」，${chapterFrom(volume.continuation)}`, icon: 'fa-book-open', action: openContinuationVolume };
    }
    if (volume.role === 'discussion' && volume.continuation) {
        if (!volume.continuation.planned) {
            return { label: '整理续写方向', desc: '先在这里和 AI 讨论想怎么续写，再点这里把定下的方向写进全书总纲', icon: 'fa-compass', action: openPlan };
        }
        return { label: '开续写卷', desc: `新开一个对话接着原作写（${chapterFrom(volume.continuation)}），带上原作结尾`, icon: 'fa-book-open', action: openContinuationVolume };
    }
    if (volume.role === 'discussion') {
        return { label: '开第一卷', desc: '这是开书讨论的对话；新开一个对话作为第一卷，自动绑定作品世界书', icon: 'fa-book-open', action: openFirstVolume };
    }
    if (!volume.cards.length) {
        const found = findOutlineReply(context);
        if (found) return { label: '保存本卷大纲', desc: `最近的回复里解析到 ${found.parsed.cards.length} 章，存进本卷后每次请求自动带上章节卡`, icon: 'fa-table-list', action: openOutline };
        return { label: '开卷排纲', desc: '分栏填好卷号和本卷主线，插入排纲指令后发送', icon: 'fa-list-ol', action: async () => insertMain(await outlineTemplate(volume), { form: '开卷排纲' }) };
    }
    if (volume.replanFrom) {
        if (findReplanReply(context, volume.replanFrom)) {
            return { label: '保存重排的大纲', desc: `最近的回复是从第 ${volume.replanFrom} 章起重排的章节卡，存进本卷（前面已定稿的卡保留）`, icon: 'fa-table-list', action: openOutline };
        }
        return { label: `重排第${volume.replanFrom}章起的大纲`, desc: '回退时选了重新排纲：写好想怎么调整，插入重排指令后发送', icon: 'fa-list-ol', action: async () => insertMain(await replanTemplate(volume, volume.replanFrom), { form: `重排第${volume.replanFrom}章起的大纲` }) };
    }
    const card = nextCard(volume);
    // 攒着没定稿的章：本卷写完了，或者攒够了设置里的章数，先定稿（收卷要用定稿时存的摘要和剧情状态）
    const waiting = unfinalized(volume);
    const every = finalizeEvery(context);
    if (waiting && (!card || waiting.to - waiting.from + 1 >= every)) {
        return { label: `定稿第${rangeLabel(waiting.from, waiting.to)}章`, desc: '写完还没定稿的几章一起定稿：剧情状态、人物条目各请求一次，摘要按章分开写', icon: 'fa-book-bookmark', action: openArchive };
    }
    if (!card && !volume.closed) {
        return { label: '收卷', desc: '生成卷回顾、重写前情提要、修订总纲、整理退役条目，确认后写回', icon: 'fa-box-archive', action: openCloseVolume };
    }
    if (!card && volume.rewrite && !volume.rewrite.merged) {
        return { label: '合并重写', desc: `重写的第 ${volume.rewrite.volume} 卷已收卷：核对后合并回主世界书「${volume.rewrite.source}」`, icon: 'fa-code-merge', action: openRewrite };
    }
    if (!card && volume.rewrite?.merged && volume.rewrite.mode === 'keep') {
        return { label: '重写已合并', desc: '保留结局的重写：后面各卷照旧在原来的对话里写', icon: 'fa-check' };
    }
    if (!card && noNextPlan) {
        return { label: '规划后续卷', desc: `全书总纲里没有第 ${volume.volume + 1} 卷的计划：先开个规划讨论定下后面怎么写；已经想好的话，也可以直接点下面的「开下一卷」`, icon: 'fa-map', action: openPlanNext };
    }
    if (!card && roughNext) {
        return { label: `细化第${volume.volume + 1}卷`, desc: `全书总纲里第 ${volume.volume + 1} 卷还只是粗纲（${roughNext}）：先开个规划讨论把它写全（规划提示词里用「细化分卷」，支线、写法、伏笔都补上），再整理进总纲、开卷；觉得够用的话，也可以直接点下面的「开下一卷」`, icon: 'fa-map', action: openPlanNext };
    }
    if (!card) return { label: '开下一卷', desc: '新开对话并沿用同一本世界书，带上本卷结尾原文用于衔接', icon: 'fa-forward-step', action: openNextVolume };
    const done = latest();
    if (done?.number === card.number) {
        const from = volume.archivedThrough + 1;
        const count = card.number - from + 1;
        const following = volume.cards.find(item => item.number > card.number);
        // 定稿频率 > 1：没攒够就先记为写完、接着写下一章；攒够了（或者这是本卷最后一章）一起定稿
        if (every > 1 && count < every && following) {
            return { label: `写第${following.number}章`, desc: `第 ${card.number} 章写好了：记为写完、先不定稿（每 ${every} 章定稿一次，还差 ${every - count} 章），插入下一章的指令。想改这一章就先改，改好再点`, icon: 'fa-feather-pointed', action: () => markWrittenAndWrite(card.number) };
        }
        return { label: `定稿第${rangeLabel(from, card.number)}章`, desc: count > 1 ? `第 ${from}～${card.number} 章一起定稿：剧情状态、人物条目各请求一次，摘要按章分开写` : '确认最近这章是定稿后归档，剧情状态更新、进度前进一章', icon: 'fa-book-bookmark', action: openArchive };
    }
    const must = card.must.replace(/\s+/g, ' ');
    return { label: `写第${card.number}章${card.title ? ` ${card.title}` : ''}`, desc: `必达：${must.length > 40 ? `${must.slice(0, 40)}…` : must}`, icon: 'fa-feather-pointed', action: writeChapter };
}

/**
 * 顶部「已启用的世界书（全局有效）」里开着的、会和本书事实混在一起的书。
 * 本书是靠对话世界书带上的，不用全局开；全局开着别的小说、快照、重写副本，酒馆会一起发给模型。
 * loadWorldInfo 走酒馆自己的缓存，不会每次刷新都去服务器读。
 */
async function strayWarning(book) {
    try {
        const found = [];
        for (const name of selectedWorldInfo()) {
            if (name === book?.name) continue;
            const label = strayBookLabel(name, await loadWorldInfo(name), book?.name ?? '');
            if (label) found.push(`「${name}」（${label}）`);
        }
        if (!found.length) return '';
        return `顶部「已启用的世界书（全局有效）」里还开着 ${found.join('、')}。它们会和${book ? '本对话的作品世界书' : '这个对话'}一起发给模型，剧情事实会混在一起，建议在那里去掉。`;
    } catch (error) {
        console.warn('[novel-writing-workflow] 检查全局世界书失败。', error);
        return '';
    }
}

/**
 * 这本书写到第几卷了，给在讨论对话里规划后续卷用（讨论对话本身不知道后来写了几卷）。
 * 卷回顾和卷末快照取大的；结尾原文只有快照里有。
 */
async function writtenSoFar(context, name) {
    const data = await readBook(context, name);
    const fromReviews = Math.max(0, ...volumeReviews(data).map(item => item.volume));
    const names = await bookNames(context);
    let snapshot = null;
    for (const number of volumeEndNumbers(names, name)) {
        snapshot = await findVolumeEnd(context, name, number, names);
        if (snapshot) break;
    }
    const fromSnapshot = Number(snapshot?.meta?.volume) || 0;
    const volume = Math.max(fromReviews, fromSnapshot);
    return { volume, names, ending: volume === fromSnapshot ? String(snapshot?.meta?.ending ?? '') : '' };
}

// 扩展面板和输入框上方的快捷按钮显示同一份状态
function showStatus(status) {
    // 正文模型每次都现取：换连接、换配置不会触发对话刷新，缓存起来会显示旧模型
    const full = { ...status, ...describeMainModel(getContext()) };
    panel?.setStatus(full);
    chips?.setStatus(full);
}

/** 当前对话绑的书是不是轻量模式。只看对话绑定的作品书 */
function isLightChat(context = getContext()) {
    const bound = context.chatMetadata?.[METADATA_KEY];
    return Boolean(bound && lightBook && baseBookName(bound) === lightBook);
}

/**
 * 这个对话算不算「在写某本书」。没绑书、但已经有大纲或卷号的也算（世界书解绑了，或者一直用角色主世界书写）：
 * 不然写章、定稿的按钮全藏了，作者会以为进度丢了。只有角色主世界书的不算，那多半是跨书共用的写作规范
 */
function inBook(context, volume = readVolume(context)) {
    return Boolean(context.chatMetadata?.[METADATA_KEY]) || volume.cards.length > 0 || volume.volume != null;
}

function setBookMode() {
    let mode = 'none';
    let voice = false;
    try {
        const context = getContext();
        const volume = readVolume(context);
        voice = Boolean(volume.styleChat);
        if (inBook(context, volume)) mode = isLightChat(context) || (!context.chatMetadata?.[METADATA_KEY] && volume.light) ? 'light' : 'plot';
    } catch {
        // 没打开对话时当作还没绑书
    }
    panel?.setBookMode?.(mode, { voice });
    chips?.setBookMode?.(mode, { voice });
}

/**
 * 轻量模式的「下一步」：排一批 → 保存章节卡 → 一章章写 → 整理并排下一批，写满换对话。判断在 light.js 的 lightStage。
 * 写完一章不用定稿：点「写下一章」时顺手把刚写的那章记为写完。
 */
function lightNext(context, volume, latest = () => latestChapterReply(context)) {
    const replyChapter = latest()?.number ?? null;
    const batchFrom = volume.replanFrom && findReplanReply(context, volume.replanFrom) ? volume.replanFrom : null;
    const stage = lightStage(volume, { replyChapter, batchFrom });
    const card = nextCard(volume);
    switch (stage) {
        case 'write':
            return { label: `写第${card.number}章`, desc: '插入写本章的指令，确认后发送；已经写好了按钮还没变（回复开头认不出章号），点面板里的「记为写完」', icon: 'fa-feather-pointed', action: writeChapter };
        case 'markAndWrite': {
            const following = volume.cards.find(item => item.number > card.number);
            return { label: `写第${following.number}章`, desc: `第 ${card.number} 章写好了：记为写完，插入下一章的指令。想改这一章就先改，改好再点`, icon: 'fa-feather-pointed', action: () => markAndWrite(card.number) };
        }
        case 'markAndTidy':
            return { label: '整理并排下一批', desc: `这一批写到第 ${card.number} 章写完了：整理人物现状和用过的花样，再排下一批`, icon: 'fa-broom', action: () => markAndTidy(card.number) };
        case 'tidy':
            return { label: '整理并排下一批', desc: `第 ${(volume.tidiedThrough ?? 0) + 1}～${volume.archivedThrough} 章还没整理：整理后排下一批，也可以跳过`, icon: 'fa-broom', action: openTidy };
        case 'saveBatch':
            return { label: '保存这批章节卡', desc: `最近的回复排好了从第 ${volume.replanFrom} 章起的章节卡，存进来后一章章写`, icon: 'fa-table-list', action: openOutline };
        case 'newSegment':
            return { label: '开新对话接着写', desc: '这个对话已经写了很多章，换个对话接着写：剧情状态、看点和最后一章的结尾都会带过去', icon: 'fa-forward-step', action: openNextSegment };
        default:
            return { label: '排一批', desc: '写上接下来想看什么，插入排下一批章节卡的指令后发送', icon: 'fa-list-ol', action: arrangeBatch };
    }
}

function showNext(item) {
    panel?.setNext(item);
    chips?.setNext(item);
}

/** 本书设置（正文要求、模式）。读不到（没绑作品书、主书读失败）返回 null：保持原样，不因为一次读失败把要求撤掉。 */
async function readBookRules(context, rulesBook, boundName, boundData, read = name => readBook(context, name)) {
    if (!rulesBook) return null;
    try {
        return readRules(rulesBook === boundName ? boundData : await read(rulesBook));
    } catch (error) {
        console.warn('[novel-writing-workflow] 读取本书设置失败，正文注入暂不带它。', error);
        return null;
    }
}

// 有一次要读世界书的刷新还没完成。这时又来一次只算进度的轻刷新，会让前一次作废（token 变了）、
// 自己又直接沿用旧的缓存返回，结果剧情状态、本书设置和故事线的注入都停在旧值。所以轻刷新在这期间升级成全量刷新
let fullPending = false;
// 规划讨论的注入（全书总纲、退役名单）是哪个对话的：切到别的对话（哪怕也是规划讨论）先撤掉，读到这个对话的书再补上
let planInjectChat = '';

/**
 * hint：刚保存的那本世界书 { name, data }（WORLDINFO_UPDATED 事件带来的整本数据，见 worldInfoRefresh）。
 * 刷新要读的正是这本时直接用它：插件自己 saveBookData 之后、作者在编辑器里改了本书之后，不用马上再整本下载一遍刚写的内容。
 */
async function refreshStatus({ readState = true, hint = null } = {}) {
    if (!panel) return;
    if (fullPending) readState = true;
    if (readState) fullPending = true;
    const token = statusToken + 1;
    try {
        await refreshStatusOnce({ readState, hint });
    } catch (error) {
        // 某个对话的数据缺字段（从备份恢复出来的、手动改过的）时同步代码会抛错；不接住的话面板会一直停在「读取中…」
        console.error('[novel-writing-workflow] 刷新面板失败。', error);
        if (token === statusToken) {
            showStatus({ book: '读取失败', bookTone: 'warn', state: error.message || '刷新面板时出错', stateTone: 'warn' });
            showNext({ label: '读取失败', desc: `${error.message || '刷新面板时出错'}。可以切换一次对话重试；一直这样请在 GitHub 上提 Issue，附上浏览器控制台里的报错` });
        }
    } finally {
        if (token === statusToken) fullPending = false;
    }
}

/**
 * 世界书保存后怎么刷新。和这个对话无关的书（作者在编辑器里改别的书，酒馆每次自动保存都发这个事件；插件存快照、副本）
 * 只轻刷新，不去服务器重读本书；是相关的书就全量刷新，并把事件带来的整本数据交给刷新直接用。
 * 「相关」= 面板显示的书、对话绑定的书和它的主书（本书设置按主书读）、借设定的原书、全局开着的书（检查误开要读它们）。
 */
function worldInfoRefresh(name, data) {
    try {
        const context = getContext();
        const volume = readVolume(context);
        const bound = context.chatMetadata?.[METADATA_KEY] ?? '';
        const related = new Set([activeBook(context)?.name, bound, bound ? baseBookName(bound) : '', readFromBook(volume.fromBook)?.source, ...selectedWorldInfo()].filter(Boolean));
        if (!related.has(name)) return { readState: false };
    } catch {
        // 取不到当前对话（没开单人对话等）：照原来全量刷新，由刷新自己处理
        return {};
    }
    return { hint: { name, data } };
}

// 消息收发、切连接引起的轻刷新：一连串事件（生成完一条回复会连着来好几个）在 150ms 内合成一次。
// 只用于轻刷新：注入只跟卷数据走，写卷数据的地方都直接 applyInjection，晚 150ms 刷面板不影响发出去的内容
let lightTimer = null;
function refreshLightSoon() {
    clearTimeout(lightTimer);
    lightTimer = setTimeout(() => {
        lightTimer = null;
        void refreshStatus({ readState: false });
    }, 150);
}

/** 把插件的注入全部撤掉，连同跟着对话走的缓存（没打开单人对话、总开关关着时） */
function clearInjections(context) {
    setWriteRules('');
    writeRulesBook = '';
    setThreads([]);
    threadsBook = '';
    lightBook = '';
    context.setExtensionPrompt(INJECT_KEY, '', 1, 1);
    context.setExtensionPrompt(SCAN_INJECT_KEY, '', -1, 0);
    context.setExtensionPrompt(VOICE_INJECT_KEY, '', 1, 2);
    context.setExtensionPrompt(PLAN_INJECT_KEY, '', 1, 1);
    planInjectChat = '';
    context.setExtensionPrompt(DRAFT_INJECT_KEY, '', 0, 0);
    context.setExtensionPrompt(WB_INJECT_KEY, '', 0, 0);
}

/** 按总开关显示或收起界面：面板只剩开关一行，快捷按钮栏和输入框左边的定稿图标整个收起来 */
function showEnabled(on) {
    panel?.setEnabled(on);
    chips?.setEnabled(on);
    const button = document.getElementById(ARCHIVE_BUTTON_ID);
    if (button) button.hidden = !on;
}

function togglePlugin(on) {
    const context = getContext();
    // 自动写本卷正靠这些注入写正文，中途撤掉会写出没有章节卡的章节：先让作者停下来
    if (!on && autopilotBusy()) {
        showEnabled(true);
        return;
    }
    clearOffToast();
    getSettings(context).enabled = on;
    context.saveSettingsDebounced();
    void refreshStatus();
    // 在输入框上方的菜单里关掉后，那排按钮跟着消失，要说清楚去哪里打开
    notice(on ? '写作助手已打开。' : '写作助手已关闭，不会再往对话里加任何内容。要用时到酒馆的扩展面板「小说写作助手」里打开。');
}

// 每个对话只提醒一次：同一个对话重新加载时也会触发 CHAT_CHANGED
const offReminded = new Set();
// 挂在屏幕上的那条提醒：切到别的对话、打开开关后要收掉，不然在别的卡的对话里看着像是在说这个对话
let offToast = null;
let offToastChat = '';
function clearOffToast() {
    if (offToast) globalThis.toastr?.clear?.(offToast, { force: true });
    offToast = null;
}

/**
 * 总开关关着、却打开了写小说的对话：提醒一次。忘了打开就直接发送的话，写出来的一章没有章节卡，外表看不出哪里不对。
 * 只认插件自己的卷数据，不认「绑了世界书」：别的卡也常给对话绑世界书，那正是作者关掉插件不想被打扰的时候。
 */
function remindOff() {
    try {
        const context = getContext();
        // 同一个对话重复加载时不收：提醒每个对话只弹一次，收了就再也看不到
        if (context.chatId !== offToastChat) clearOffToast();
        if (pluginOn(context) || !context.chatId || offReminded.has(context.chatId)) return;
        const volume = readVolume(context);
        if (!volume.cards.length && !volume.role && !volume.draft && !volume.fromBook && !volume.borrowed) return;
        offReminded.add(context.chatId);
        offToastChat = context.chatId;
        offToast = globalThis.toastr?.warning?.('写作助手关着，这个对话是写小说用的：现在发送不会带上章节卡和本书设置。点这里打开。', '小说写作助手', { escapeHtml: true, timeOut: 15000, extendedTimeOut: 10000, onclick: () => togglePlugin(true) });
    } catch {
        // 没打开单人对话（群聊、欢迎页）：没什么要提醒的
    }
}

async function refreshStatusOnce({ readState, hint = null }) {
    // 切对话时会连发几次刷新，只让最后一次的结果落到界面上。
    const token = ++statusToken;
    // 事件带来的数据只认整本（entries 是对象且不空）；空书照旧走 readBook，由它分清「不存在」和「本来就空」
    const wholeBook = data => Boolean(data?.entries && typeof data.entries === 'object' && !Array.isArray(data.entries) && Object.keys(data.entries).length > 0);
    // 插件几秒内刚写回的这本（recentlyWritten）也算：存完书后事件刷新一次、弹窗 onSaved 又刷新一次，第二次不用再下载
    const fresh = name => (hint && hint.name === name && wholeBook(hint.data) ? hint.data : wholeBook(recentlyWritten(name)) ? recentlyWritten(name) : null);
    // 总开关关着：撤掉注入就结束，不读世界书。要放在 token 加一之后，关之前还没跑完的那次刷新才会作废，不会把注入又设回来
    const on = pluginOn(getContext());
    showEnabled(on);
    if (!on) {
        clearInjections(getContext());
        return;
    }
    let context;
    let book;
    try {
        context = getContext();
        book = activeBook(context);
    } catch {
        clearInjections(getContext());
        setBookMode();
        chips?.setMode({ relevant: false });
        chips?.setPromptSet(null);
        showStatus({ book: '未打开单人写作对话', bookTone: 'muted', state: '—', stateTone: 'muted' });
        showNext({ label: '先打开一个单人写作对话', desc: '在左边角色列表里选一个角色开聊天（建议专门建一个写小说用的角色）；第一次用可以先看底部「上手指南」' });
        return;
    }
    const volume = readVolume(context);
    // 「下一步」等快捷按钮只在小说相关的对话里出现：和别的角色普通聊天时不该冒出「新建小说世界书」
    chips?.setMode({
        enabled: getSettings(context).showChips !== false,
        relevant: Boolean(context.chatMetadata?.[METADATA_KEY]) || Boolean(volume.role) || Boolean(volume.borrowed) || Boolean(volume.draft) || Boolean(volume.fromBook) || volume.cards.length > 0,
    });
    // 规划提示词不跟 relevant 走：开书讨论在建世界书之前，那时对话还不算「小说相关」，却正是要用的时候
    chips?.setPromptSet(PLAN_PROMPT_SETS[promptSetFor(volume)] ?? null);
    // 每次刷新都按当前对话重设注入：换到别的对话时，上一卷的章节卡不能跟过去。
    // 本书正文要求同理：换了书先撤掉，下面读到这本书的再补上。只认对话绑定的作品书，重写副本按主书算
    const rulesBook = context.chatMetadata?.[METADATA_KEY] ? baseBookName(context.chatMetadata[METADATA_KEY]) : '';
    if (rulesBook !== writeRulesBook) {
        setWriteRules('');
        writeRulesBook = '';
    }
    if (lightBook && rulesBook !== lightBook) lightBook = '';
    setBookMode();
    const boundBook = context.chatMetadata?.[METADATA_KEY] ?? '';
    if (boundBook !== threadsBook) {
        setThreads([]);
        threadsBook = '';
    }
    applyInjection(context, volume);
    // 底稿只在建书之前带：建好之后内容都进了世界书，再带就是重复发一万多字。
    // 放在提示词里（IN_PROMPT）而不是聊天末尾：它是背景资料，不是最新的一句话
    context.setExtensionPrompt(DRAFT_INJECT_KEY, draftPrompt(context, volume), 0, 0, false, 0);
    const fromBook = readFromBook(volume.fromBook);
    if (fromBook && !context.chatMetadata?.[METADATA_KEY] && volume.role !== 'discussion') {
        // 每次刷新都读（酒馆自己有缓存，不费事）：讨论途中作者可能重新导入了原书
        // 读到空书时 readSourceBook 会再列一次名单分清「没了」和「本来就空」；只在出问题时多这一个请求
        const read = await readSourceBook(context, fromBook.source);
        if (read.error) console.warn('[novel-writing-workflow] 读取原书失败', read.error);
        fromBookCache = { name: fromBook.source, data: read.data, missing: !!read.problem, problem: read.problem, error: read.error ?? null };
        // 读原书的时候作者可能已经切到别的对话：这次刷新作废，不能把这本书的设定注入到那个对话里
        if (token !== statusToken) return;
    }
    applyFromBookInjection(context, volume);
    const isPlanChat = volume.role === 'discussion' && volume.continuation?.kind === 'plan';
    // 不是规划讨论、或者注入是别的对话留下的（从书 A 的规划讨论切到书 B 的）：先撤掉。
    // 不能每次都撤：消息增删的轻刷新不读世界书，撤了就补不回来，这个对话之后发的消息都不带总纲
    if (!isPlanChat || planInjectChat !== context.chatId) {
        context.setExtensionPrompt(PLAN_INJECT_KEY, '', 1, 1);
        planInjectChat = '';
    }
    const sameChat = stateCache.chatId === context.chatId;
    // 「最近一章」这两处中间没有 await，对话不会变：只扫一遍（每次扫都要把消息逐条过一遍正文清理）。
    // 读完世界书后的那次 computeNext 隔着 await，照旧重新找
    const latest = onceValue(() => latestChapterReply(context));
    showNext(computeNext(context, book, volume, { noNextPlan: sameChat && stateCache.noNextPlan, roughNext: sameChat ? stateCache.roughNext ?? null : null, written: sameChat ? stateCache.written ?? 0 : 0, latest }));

    const view = { ...describeVolume(context, book, volume), ...describeLength(context, volume, latest) };
    if (!book) {
        const warning = await strayWarning(book);
        if (token !== statusToken) return;
        stateCache = { chatId: context.chatId, book: '还没有，开新书时会自动建好。接着写以前的书，点「选择」', bookTone: 'muted', state: '—', stateTone: 'muted', warning };
        showStatus({ ...stateCache, ...view });
        return;
    }
    const bookLabel = context.chatMetadata?.[METADATA_KEY] ? book.name : `${book.name}（角色主世界书）`;
    // 消息增删只影响进度和下一步，不必每次都去服务器重读世界书。
    if (!readState && stateCache.chatId === context.chatId && stateCache.book === bookLabel) {
        showStatus({ ...stateCache, ...view });
        return;
    }
    showStatus({ book: bookLabel, state: '读取中…', stateTone: 'muted', warning: sameChat ? stateCache.warning ?? '' : '', ...view });
    let next;
    let bookRules = null;
    let threadList = null;
    let planText = null;
    const warning = await strayWarning(book);
    try {
        const read = name => fresh(name) ?? readBook(context, name);
        const data = await read(book.name);
        bookRules = await readBookRules(context, rulesBook, book.name, data, read);
        if (boundBook && book.name === boundBook) threadList = readThreads(data);
        const entry = findState(data);
        const chapter = entry?.content?.match(new RegExp(`^${STATE_TITLE}｜截至(.+)$`, 'm'))?.[1];
        // 常驻字数一起显示：超预算是幻觉的主要来源之一，越早看到越好处理。
        const used = constantChars(data);
        const budget = getLimit(context, 'constantLimit');
        const usage = `常驻 ${used}/${budget} 字`;
        next = !entry
            ? { state: `尚未归档，首次「定稿归档」时创建 · ${usage}`, stateTone: used > budget ? 'warn' : 'muted' }
            : { state: `截至${chapter ?? '（未标章号）'} · ${usage}`, stateTone: used > budget ? 'warn' : 'ok' };
        // 收卷后总纲里找不到下一卷：「下一步」提示先规划，而不是直接开下一卷
        const closedHere = volume.closed && Number.isInteger(volume.volume) && (!volume.rewrite || (volume.rewrite.merged && volume.rewrite.mode === 'change'));
        const noNextPlan = closedHere && !outlineHasVolume(data, volume.volume + 1, toChineseNumber);
        // 有下一卷但还只是粗纲：「下一步」先提示细化（见 planning.js 的 outlineVolumeRough）
        const roughNext = closedHere && !noNextPlan ? outlineVolumeRough(data, volume.volume + 1) : null;
        if (isPlanChat) {
            const reused = Number.isInteger(volume.continuation.planFrom);
            planText = planInjection(data, volume.continuation.lastVolume, { reused });
        }
        // 讨论对话要知道书已经写到第几卷（按卷回顾算，便宜，不用去翻快照列表）
        const written = volume.role === 'discussion' ? Math.max(0, ...volumeReviews(data).map(item => item.volume)) : 0;
        next = { chatId: context.chatId, book: bookLabel, bookTone: 'ok', noNextPlan, roughNext, written, ...next };
    } catch (error) {
        next = { chatId: context.chatId, book: bookLabel, bookTone: 'warn', state: error.message || '读取世界书失败', stateTone: 'warn' };
    }
    if (token !== statusToken) return;
    // 读世界书期间切了对话的话上面就返回了：规划注入只在确认还是这个对话之后才设，免得带进别的对话
    if (planText !== null) {
        context.setExtensionPrompt(PLAN_INJECT_KEY, planText, 1, 1, false, 0);
        planInjectChat = context.chatId;
    }
    if (bookRules !== null || threadList !== null) {
        if (bookRules !== null) {
            setWriteRules(bookRules.write, bookRules.voice);
            writeRulesBook = rulesBook;
            maybeVoiceHint(context, rulesBook, bookRules, volume);
            lightBook = isLight(bookRules) ? rulesBook : '';
            setBookMode();
        }
        if (threadList !== null) {
            setThreads(threadList);
            threadsBook = boundBook;
        }
        applyInjection(context, volume);
    }
    stateCache = { ...next, warning };
    showStatus({ ...stateCache, ...view });
    // 读完世界书再算一次：开卷前后、轻量模式这些都要读到书才知道
    showNext(computeNext(context, book, volume, { noNextPlan: next.noNextPlan, roughNext: next.roughNext ?? null, written: next.written }));
}

/** 正文类指令：按设置先切到写作用的连接，再插入输入框。 */
/**
 * 自动写作发正文类指令前的准备：和 insertMain 一样加「附带定稿资料」的钩子、切到写正文用的连接，
 * 区别是切换失败要抛错停下（insertMain 只提醒，因为插进输入框后用户还会看一眼再发）。
 */
async function prepareMain(text) {
    if (getSettings(getContext()).stateInReply && isChapterInstruction(text)) text = withTailHook(text);
    const switched = await switchMainProfile(getContext());
    if (switched) notice(switched);
    return text;
}

async function openAutopilot() {
    try {
        activeChat(getContext());
        await showAutopilotDialog({ getContext, notice, autopilot });
    } catch (error) {
        notice(error.message || '无法打开自动写作。', 'error');
    }
}

async function openExport() {
    try {
        const target = await selectedNovel();
        if (!target) return;
        await showExportDialog({ getContext, notice, target });
    } catch (error) {
        notice(error.message || '无法导出本卷。', 'error');
    }
}

// 插指令进行中（切连接配置要等几秒）：再点一次直接忽略，不然会并发跑两条 /profile、插两份指令
let inserting = false;
// 分栏填写弹窗开着：再点一次排纲 / 写本章不再叠一个弹窗
let filling = false;

/**
 * 带填写栏的指令先弹窗分栏填（fill-form.js），返回拼好的指令；作者取消、或弹窗已经开着返回 null。
 * 没有可填的栏、或设置里关掉了分栏填写，原样返回，照旧整条插进输入框。
 */
async function fillIn(text, title) {
    const context = getContext();
    if (getSettings(context).fillForm === false) return text;
    const form = parseFillForm(text);
    if (!form) return text;
    if (filling) return null;
    filling = true;
    try {
        return await showFillDialog({ getContext, title, form, draftKey: `${context.chatId}|${title}` });
    } finally {
        filling = false;
    }
}

/** form：指令名（弹窗标题）。给了就先走分栏填写，取消就什么都不插。done：插好后的提示，不给就用通用的那句 */
async function insertMain(text, { cursorAt = null, form = '', done } = {}) {
    if (autopilotBusy() || inserting) return;
    if (form) {
        const filled = await fillIn(text, form);
        if (filled === null) return;
        // 拼回的栏目顺序、空行可能和原文不一样，原来按原文算的光标位置不再准，放到末尾
        if (filled !== text) cursorAt = null;
        text = filled;
        // 弹窗开着的这段时间自动写本卷可能已经开始了
        if (autopilotBusy()) return;
    }
    // 开了「正文结尾附带剧情状态」：要输出整章正文的指令，把「只输出正文」改成「写完正文再附定稿资料」，
    // 不改的话输入框里的「只输出正文」和注入里的规则互相矛盾，模型多半听离得近的那句，资料就不写了
    if (getSettings(getContext()).stateInReply && isChapterInstruction(text)) text = withTailHook(text);
    // insertTemplate 是接在已有文字后面的：双击「写本章」会插出两份一样的指令，一起发出去
    const composer = document.getElementById('send_textarea');
    const body = String(text ?? '').trim();
    if (body && composer?.value.includes(body)) {
        notice('输入框里已经有这条指令了。', 'info');
        composer.focus();
        return;
    }
    inserting = true;
    try {
        try {
            const switched = await switchMainProfile(getContext());
            if (switched) notice(switched);
        } catch (error) {
            notice(error.message, 'warning');
        }
        insertTemplate(text, cursorAt, done);
    } finally {
        inserting = false;
    }
}

/**
 * 字数折扣打过头、写短了：比例往回加一档（作者定的规则），再插一条和「写本章」一样的指令重写。
 * 用同一条写本章指令而不是扩写：字数校准认初稿只认写本章指令写出来的版本，重写的这一版要算数。
 * 短稿打上作废标记并隐藏：它常常不到新稿的一半，定稿时 draftRangeFor 不把它当旧版本，不处理的话会一直留在上下文里发给模型。
 */
async function rewriteShortChapter(card, index) {
    if (autopilotBusy()) return;
    try {
        const context = getContext();
        activeChat(context);
        const volume = readVolume(context);
        const calibration = readCalibration(volume);
        const factor = raiseFactor(calibration.factor);
        const next = { ...volume, lengthCalibration: { ...calibration, factor } };
        // 卷数据、作废标记、隐藏都先改内存，最后只存一次整个对话（以前连着存三次）
        context.updateChatMetadata({ [VOLUME_KEY]: next });
        applyInjection(context, next);
        const message = context.chat[index];
        if (message && !message.is_user && leadingChapter(messageText(context, message, index)) === card.number) {
            // 紧挨着的那条写本章指令一起藏：留着的话下次发送时模型会看到两条一样的指令
            const start = context.chat[index - 1]?.is_user ? index - 1 : index;
            const flag = { at: new Date().toISOString(), reason: 'length' };
            for (let i = start; i <= index; i++) context.chat[i].extra = { ...(context.chat[i].extra ?? {}), [DISCARDED_FLAG]: flag };
            markMessagesHidden(context, [[start, index]]);
        }
        await context.saveChat();
        await insertMain(chapterInstruction(next, card));
        notice(`字数比例已从 ${Math.round(calibration.factor * 100)}% 调到 ${Math.round(factor * 100)}%，短的那一版已隐藏，重写第 ${card.number} 章的指令已插进输入框，发送后会写出新的一版。`, 'success');
    } catch (error) {
        notice(error.message || '无法插入重写指令。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

async function writeChapter() {
    try {
        const context = getContext();
        activeChat(context);
        const volume = readVolume(context);
        const card = nextCard(volume);
        if (!card) {
            notice(volume.cards.length ? '本卷大纲里的章节都已定稿。' : '还没有保存本卷大纲，已插入空白章节卡。', 'warning');
            return insertMain(withChatExtra(templates['写本章'], getPromptExtra(context, 'writeChapter')), { form: '填写章节卡' });
        }
        await insertMain(chapterInstruction(volume, card));
    } catch (error) {
        notice(error.message || '无法插入章节卡。', 'error');
    }
}

const rangeLabel = (from, to) => (from < to ? `${from}～${to}` : `${to}`);

/** 剧情模式攒章定稿：把刚写好的第 n 章记为写完（不定稿），再插下一章的指令 */
async function markWrittenAndWrite(number) {
    if (autopilotBusy()) return;
    try {
        const context = getContext();
        const volume = readVolume(context);
        if (number > progressThrough(volume)) {
            const next = withLengthSamples({ ...volume, writtenThrough: number }, context.chat, progressThrough(volume) + 1, number, message => messageText(context, message), lengthCalibrationOn(context));
            await writeVolume(context, next);
            applyInjection(context, next);
        }
        await writeChapter();
    } catch (error) {
        notice(error.message || '无法记为写完。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

// ---- 轻量模式（light.js）----

/** 把刚写好的第 n 章记为写完。轻量模式不逐章定稿，进度只靠这一步往前走 */
async function markDone(number) {
    const context = getContext();
    const volume = readVolume(context);
    if (number > volume.archivedThrough) {
        const next = withLengthSamples({ ...volume, archivedThrough: number }, context.chat, volume.archivedThrough + 1, number, message => messageText(context, message), lengthCalibrationOn(context));
        await writeVolume(context, next);
        applyInjection(context, next);
    }
}

/**
 * 面板「记为写完」：回复开头认不出章号时「下一步」一直停在「写第N章」，进度推不动，这里让作者手动推。
 * 认不出时顺手补上章号标题：整理、导出、查原文都靠正文开头认章，只推进度的话这一章的正文还是找不到。
 */
async function markDoneManual() {
    if (autopilotBusy()) return;
    try {
        if (!isLightChat()) {
            notice('「记为写完」只在轻量模式里用；剧情模式写完一章点「定稿归档」。', 'info');
            return;
        }
        const context = getContext();
        const chat = activeChat(context);
        const volume = readVolume(context);
        const card = nextCard(volume);
        if (!card) {
            notice(volume.cards.length ? '这一批的章节卡都记为写完了：点「整理并排下一批」。' : '还没有章节卡：先「排一批」。', 'info');
            return;
        }
        const target = markDoneTarget(context.chat, card.number, message => messageText(context, message));
        if (!target) {
            notice(`聊天里还没有 AI 写的回复，先写第 ${card.number} 章。`, 'warning');
            return;
        }
        const label = chapterLabel(volume, card);
        if (!target.matches) {
            const original = { message: context.chat[target.index], mes: context.chat[target.index]?.mes };
            const answer = await showMarkDoneDialog({ getContext, label, target });
            if (!answer) return;
            const live = getContext();
            assertWritingChat(chat, live);
            if (answer.addHeading) await addChapterHeading(live, target.index, original, label, card.number);
        }
        await markDone(card.number);
        notice(`已把第 ${card.number} 章记为写完。`, 'success');
    } catch (error) {
        notice(error.message || '无法记为写完。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

/** 在第 index 条消息开头补上章号标题并存盘。补完先按「页面上看到的正文」再认一遍，认不出就不改（多半是正则把开头改掉了） */
async function addChapterHeading(context, index, original, heading, number) {
    const message = context.chat[index];
    // 弹窗开着时删过、滑过、改过消息，同一个下标可能已经是别的回复或别的版本了
    if (!message || message !== original.message || message.mes !== original.mes) throw new Error('那条回复变了（可能被删了或换了位置），没有改动，请重试。');
    const mes = withChapterHeading(message.mes, heading);
    if (leadingChapter(messageText(context, { ...message, mes })) !== number) {
        throw new Error(`补上标题后还是认不出章号（可能被正则或预设的格式改掉了），没有改动。请手动编辑这条回复，把「${heading}」单独放在第一行。`);
    }
    message.mes = mes;
    // 有多个滑动版本时当前显示的那版也要改，不然左右滑一下又变回没标题的
    if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id) && message.swipe_id < message.swipes.length) message.swipes[message.swipe_id] = mes;
    context.updateMessageBlock?.(index, message);
    await context.saveChat();
}

async function markAndWrite(number) {
    if (autopilotBusy()) return;
    try {
        await markDone(number);
        await writeChapter();
    } catch (error) {
        notice(error.message || '无法记为写完。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

async function markAndTidy(number) {
    if (autopilotBusy()) return;
    try {
        await markDone(number);
    } catch (error) {
        notice(error.message || '无法记为写完。', 'error');
        return;
    }
    await openTidy();
}

/** 排一批：插入指令，记下这批从第几章起（保存章节卡时按它合并，前面写完的卡留着） */
async function arrangeBatch() {
    if (autopilotBusy()) return;
    try {
        const context = getContext();
        const bound = context.chatMetadata?.[METADATA_KEY];
        if (!bound) throw new Error('这个对话还没绑定作品世界书。');
        const chat = activeChat(context);
        const volume = readVolume(context);
        const from = volume.archivedThrough + 1;
        if (nextCard(volume)) notice(`这一批还有没写的章节卡（第 ${nextCard(volume).number} 章起），保存新排的卡时会换掉它们。`, 'warning');
        const data = await readBook(context, baseBookName(bound));
        const rules = readRules(data);
        const prompt = batchPrompt({ from, count: BATCH_SIZE, looks: readLooks(data), position: positionText(rules), plan: rules.plan });
        // 分栏填写放在记 replanFrom 之前：取消了就当没点过，不留下「这一批从第几章起」的记号
        const text = await fillIn(withChatExtra(prompt, getPromptExtra(context, 'outline')), '排一批');
        if (text === null) return;
        // 读世界书要走网络、弹窗也可能开了很久：这段时间切了对话，writeVolume 会写进当前（别的）对话，整份覆盖它的本卷数据。
        // 确认没切走，并且按现在的本卷数据写，只改 replanFrom
        const live = getContext();
        assertWritingChat(chat, live);
        if (autopilotBusy()) return;
        await writeVolume(live, { ...readVolume(live), replanFrom: from });
        await insertMain(text);
    } catch (error) {
        notice(error.message || '无法插入排一批的指令。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

async function openTidy() {
    if (autopilotBusy()) return;
    try {
        await showTidyDialog({ getContext, notice, onArrange: arrangeBatch });
    } catch (error) {
        notice(error.message || '无法打开整理。', 'error');
    } finally {
        void refreshStatus();
    }
}

function openNextSegment() {
    return openVolumeChat({ first: false, light: true });
}

async function openLightBook() {
    try {
        await showLightBookDialog({ getContext, notice, onCreated: () => void refreshStatus() });
    } catch (error) {
        notice(error.message || '无法轻量开书。', 'error');
    }
}

/** 用现成世界书开书：先体检、复制成副本，再走轻量开书（在副本上加人设、看点、本书设置） */
async function openFromWorldbook() {
    try {
        const context = getContext();
        const volume = readVolume(context);
        // 剧情模式的讨论对话里（体检过、还没建书）可以重新体检，按上次的结果预填，讨论记录不丢
        const previous = !context.chatMetadata?.[METADATA_KEY] && volume.role !== 'discussion' ? readFromBook(volume.fromBook) : null;
        if (!previous) assertFreshChat(context);
        const chat = activeChat(context);
        const result = await showWorldbookCheckDialog({ getContext, previous });
        if (!result) return;
        if (result.mode === 'plot') {
            // 剧情模式：体检结果先存在这个对话里，聊定故事后「新建小说世界书」时才按它复制原书
            const live = getContext();
            assertWritingChat(chat, live);
            result.done();
            await writeVolume(getContext(), { ...readVolume(live), fromBook: result.state, ...(previous ? {} : { newBook: null }) });
            notice(previous
                ? `体检结果已更新。之后讨论时附上的设定、建书时复制的条目都按新的来。`
                : `已在这个对话里接上《${result.state.source}》的设定。和 AI 聊这本书讲什么故事（输入框上方「规划提示词」有专门的几步），聊定了点「新建小说世界书」。`, 'success');
            await refreshStatus();
            return;
        }
        await showLightBookDialog({ getContext, notice, onCreated: () => void refreshStatus(), base: result.data, prefill: result.prefill });
    } catch (error) {
        notice(error.message || '无法用现成世界书开书。', 'error');
    }
}

async function openLooks() {
    try {
        await showLooksDialog({ getContext, notice });
    } catch (error) {
        notice(error.message || '无法打开看点。', 'error');
    }
}

async function openUpgrade() {
    if (autopilotBusy()) return;
    try {
        await showUpgradeDialog({ getContext, notice, onDone: () => void refreshStatus() });
    } catch (error) {
        notice(error.message || '无法升级。', 'error');
    } finally {
        void refreshStatus();
    }
}

async function openOutline() {
    // 弹窗打开时预填的「已定稿至」是当时的进度：自动写作在这期间定稿了几章，保存时会把进度写回旧值
    if (autopilotBusy()) return;
    try {
        await showOutlineDialog(getContext, notice);
    } catch (error) {
        notice(error.message || '无法打开本卷大纲。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

/**
 * 排纲指令。续写卷（或接着写的卷）进度不是从 0 开始时，告诉模型章号从哪一章起编，
 * 否则模型会从第 1 章排起，和原作的章号对不上，「写本章」也就取不到卡。
 */
async function outlineTemplate(volume) {
    const base = outlineBase(volume);
    const read = readOnce();
    return withChatExtra(withPlanThreads(withPlanRules(base, await planRules(read)), await planThreads(read), volume.volume), getPromptExtra(getContext(), 'outline'));
}

/** 回退后重排的指令：和开卷排纲一样带上本书设置和故事线 */
async function replanTemplate(volume, from) {
    const base = replanPrompt(volume, from);
    const read = readOnce();
    return withPlanThreads(withPlanRules(base, await planRules(read)), await planThreads(read), volume.volume);
}

/**
 * 一次拼指令里同一本书只读一次：本书设置按主书读、故事线按对话绑的书读，不是重写副本时是同一本，以前读两遍。
 * 存的是请求本身，读失败两边各自照原来的样子提醒。
 */
function readOnce() {
    const pending = new Map();
    return name => {
        if (!pending.has(name)) pending.set(name, readBook(getContext(), name));
        return pending.get(name);
    };
}

/**
 * 故事线表。跟着对话绑的书读（重写时是工作副本：进度属于剧情，重写卷的进度就该是工作副本里那份）。
 * 读失败时提醒一句、照常插入指令。
 */
async function planThreads(read = name => readBook(getContext(), name)) {
    const context = getContext();
    const name = context.chatMetadata?.[METADATA_KEY];
    if (!name) return [];
    try {
        return readThreads(await read(name));
    } catch (error) {
        notice(`读取故事线失败，这次的排纲指令里没带上：${error.message || error}`, 'warning');
        return [];
    }
}

/**
 * 本书设置（定位 + 排纲要求）。每次现读世界书：作者刚在弹窗里改完就排纲，用缓存会带上旧的。
 * 只读对话绑定的作品书（重写副本按主书读）；读失败时提醒一句、照常插入指令，不挡排纲。
 */
async function planRules(read = name => readBook(getContext(), name)) {
    const context = getContext();
    const name = context.chatMetadata?.[METADATA_KEY];
    if (!name) return {};
    try {
        return readRules(await read(baseBookName(name)));
    } catch (error) {
        notice(`读取本书设置失败，这次的排纲指令里没带上：${error.message || error}`, 'warning');
        return {};
    }
}

/**
 * 合并入口（1.31.0）：先弹选择窗，再走选中的那个功能原来的入口。
 * 各入口自己的检查（自动写作在跑、对话已经属于别的书……）照旧由它们做，这里不重复。
 */
const CHOICE_ACTIONS = {
    talk: startTalking,
    newBook: () => openNewBook(),
    importDraft: () => openImportDraft(),
    fromWorldbook: () => openFromWorldbook(),
    lightBook: () => openLightBook(),
    continueBook: () => openContinuation({ preset: { purpose: 'continue' } }),
    adaptBook: () => openAdapt(),
    borrowBook: () => openContinuation({ preset: { purpose: 'borrow' } }),
    spiceBook: () => openSpice(),
    rollback: () => openRollback(),
    rewrite: () => openRewrite(),
    exportVolume: () => openExport(),
    backup: () => openBackup(),
    cleanSnapshots: () => openCleanup(),
};

let choosing = false;

async function choose(build) {
    if (choosing) return;
    choosing = true;
    let picked = null;
    try {
        const context = getContext();
        const chat = activeChat(context);
        picked = await askChoice(getContext, build(context));
        // 选择窗开着时对话可能换了（自动写作开新对话、别的扩展切换）：选项是按原来那个对话给的
        if (picked) assertWritingChat(chat, getContext());
    } catch (error) {
        picked = null;
        notice(error.message || '无法打开。', 'error');
    } finally {
        choosing = false;
    }
    if (picked) await CHOICE_ACTIONS[picked]?.();
}

function openStart() {
    return choose(context => ({
        title: '开新书',
        intro: '你现在手上有什么？',
        items: startChoices({ talked: hasTalked(context) }),
        note: '不管选哪种，插件都会给这本书建一本「世界书」：替你记着人物、设定和写到哪了，写每一章时自动带给 AI。你不用自己动手建。',
    }));
}

function openFromNovel() {
    return choose(() => ({ title: '从别人的小说开始', intro: '想拿这本小说做什么？', items: sourceChoices() }));
}

function openRedo() {
    return choose(context => ({
        title: '回退 / 重写',
        intro: '想从哪里重来？',
        items: redoChoices(readVolume(context)),
        note: '只想改某一章的文字、剧情不变，不用来这里：直接改那一章的正文就行。',
    }));
}

function openKeep() {
    return choose(context => ({
        title: '备份与导出',
        items: keepChoices({ bound: inBook(context), light: isLightChat(context), discussion: readVolume(context).role === 'discussion' }),
    }));
}

/** 「只有个想法」：直接把这个对话该用的那套规划提示词的第一条填进输入框，不用新手自己去找「规划提示词」 */
async function startTalking() {
    const set = PLAN_PROMPT_SETS[promptSetFor(readVolume(getContext()))] ?? PLAN_PROMPT_SETS.newbook;
    // 接下来该做什么直接写进插入后的那条提示：连弹两条，新用户先看到的是没用的那句
    await insertPlanPrompt(set.items[0], '提示词已填进输入框：把【】下面的空位填上（没想好的删掉），再点发送。聊完这一步，后面几步在输入框上方「规划提示词」里。');
}

async function insertPlanPrompt(item, done) {
    // 定文风的「试写对比」「专项调整」：附上本书现在的正文要求和文风，试写照写正文时真正发出去的要求来
    const text = item.withBookRules ? `${item.text}\n\n${await voiceRulesNote(getContext)}` : item.text;
    await insertMain(text, { cursorAt: firstBlank(text), done });
}

// 自动写作在跑时不让恢复：恢复会覆盖它正在写的对话和世界书
async function openBackup() {
    if (autopilotBusy()) return;
    try {
        await showBackupDialog({ getContext, notice });
    } catch (error) {
        notice(error.message || '无法打开备份与恢复。', 'error');
    }
}

async function openImportDraft() {
    try {
        await showDraftDialog({ getContext, notice, onImported: () => void refreshStatus() });
    } catch (error) {
        notice(error.message || '无法导入大纲。', 'error');
    }
}

async function openThreads() {
    // 下面几个弹窗都是「读世界书 → 改 → 整本写回」，和自动写作的定稿同时写会丢掉其中一方的改动
    if (autopilotBusy()) return;
    try {
        await showThreadsDialog({ getContext, notice, onSaved: () => void refreshStatus() });
    } catch (error) {
        notice(error.message || '无法打开故事线。', 'error');
    }
}

/**
 * 世界书体检（已经绑定的书）：同一套分类和检查，确认后直接改这本书；改之前存一份快照。
 * 用现成世界书开的书还能对比合并原书新版本。重写副本里不做：改了副本，合并回主书时会被整本覆盖。
 */
async function openCheckBook() {
    if (autopilotBusy()) return;
    try {
        const context = getContext();
        const target = activeBook(context);
        if (!target || !context.chatMetadata?.[METADATA_KEY]) throw new Error('这个对话还没绑定作品世界书。');
        if (readVolume(context).rewrite) throw new Error('重写本卷的对话里改的是工作副本，体检请回到这本书平时写作的对话里做。');
        const data = await readBook(context, target.name);
        const result = await showWorldbookCheckDialog({ getContext, target: { name: target.name, data } });
        if (!result) return;
        if (result.mode === 'source') {
            const picked = await showSourceUpdateDialog({ getContext, target: { name: target.name, data } });
            if (!picked) return;
            await writeChecked(target, '合并原书新版本前', book => {
                const done = applySourceUpdate(book, picked.source, picked, { createEntry: createWorldInfoEntry, sourceName: picked.sourceName });
                return `新加 ${done.added} 条，换成新版 ${done.changed} 条`;
            });
            return;
        }
        await writeChecked(target, '体检前', book => {
            const counts = applyInPlace(book, result.plan, { protagonist: result.protagonist, removedKeys: result.removedKeys });
            if (result.style || result.voice || result.pace) {
                const rules = mergeMigrated(readRules(book), result);
                applyRules(book, rules, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            }
            const protectedCount = result.protect ? protectKeyEntries(book) : 0;
            return [
                counts.disable + counts.migrate ? `停用 ${counts.disable + counts.migrate} 条` : '',
                counts.trigger ? `${counts.trigger} 条改成按关键词触发` : '',
                counts.drop ? `删掉 ${counts.drop} 条` : '',
                counts.keys ? `${counts.keys} 条删了关键词` : '',
                result.style || result.voice ? '写作要求并进了本书设置' : '',
                protectedCount ? `${protectedCount} 条关键条目设成不受预算限制` : '',
            ].filter(Boolean).join('，') || '没有要改的';
        });
        await result.done();
    } catch (error) {
        notice(error.message || '无法体检这本书。', 'error');
    }
}

/** 改作品世界书之前存一份带时间的快照，改完写回；change 返回一句改了什么 */
async function writeChecked(target, label, change) {
    const live = getContext();
    assertSameChat(target, live);
    const book = await readBook(live, target.name);
    // 快照名带上时间（月日-时分），体检几次就留几份；不用冒号，有的系统文件名里不能有
    // 同一分钟里体检两次，第二次不能盖掉第一次之前的那份（那才是真正改之前的版本），重名就加序号
    const now = new Date();
    const pad = value => String(value).padStart(2, '0');
    const stamp = `${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    // 页面知道的名单就够：本页刚存的快照已经刷新进名单，别的设备同一分钟体检同一本书可以不管
    const taken = new Set(await shownBookNames(live));
    let snapLabel = `${label}${stamp}`;
    for (let n = 2; taken.has(snapshotName(target.name, snapLabel)); n++) snapLabel = `${label}${stamp}-${n}`;
    const snapshot = await saveSnapshot(live, target.name, snapLabel, { kind: 'check' }, book);
    const summary = change(book);
    assertSameChat(target, getContext());
    await saveBookData(live, target.name, book);
    notice(`已改好「${target.name}」：${summary}。改之前的版本存在「${snapshot}」。`, 'success');
    await refreshStatus();
}

async function openBookRules() {
    if (autopilotBusy()) return;
    try {
        await showBookRulesDialog({ getContext, notice, onSaved: () => void refreshStatus(), onDefineVoice: () => void openVoice(), onSpeech: () => void openSpeech(), onCheck: () => void openCheckBook() });
    } catch (error) {
        notice(error.message || '无法打开本书设置。', 'error');
    }
}

function outlineBase(volume) {
    let base = templates['开卷排纲'];
    const rewrite = volume.rewrite;
    if (rewrite && !rewrite.merged) {
        const note = rewrite.mode === 'keep'
            ? `这是第${rewrite.volume}卷的重写：过程可以和原版完全不同，但本卷最后要收在【重写目标·本卷结局】的局面。`
            : `这是第${rewrite.volume}卷的重写：结局可以和原版不同，后面各卷会跟着重写。`;
        // 指令正文里也提到【本卷主线或调整】，只能按「独占一行」定位到填写栏，替换第一处会插进说明句里
        base = base.replace('\n【本卷主线或调整】\n', `\n【重写说明】${note}原版本卷目标：${rewrite.originalGoal || '（没有记录）'}\n\n【本卷主线或调整】\n`)
            .replace('【卷号】', `【卷号】第${rewrite.volume}卷`);
    }
    if (!volume.archivedThrough || volume.cards.length) return base;
    return base.replace('【卷号】', `【章号】已写到第${volume.archivedThrough}章，本卷从第${volume.archivedThrough + 1}章开始编号。\n\n【卷号】${volume.volume ? `第${volume.volume}卷` : ''}`);
}

let continuationOpen = false;

/** preset：{ purpose: 'continue' | 'borrow' | 'adapt' }，用途在「从别人的小说开始」里已经选过，弹窗里不再问一遍 */
async function openContinuation({ preset = null } = {}) {
    if (continuationOpen) return;
    continuationOpen = true;
    try {
        activeChat(getContext());
        await showContinuationDialog({ getContext, notice, preset, onInsert: (text, options) => insertMain(text, options) });
    } catch (error) {
        notice(error.message || '无法打开续写。', 'error');
    } finally {
        continuationOpen = false;
        void refreshStatus();
    }
}

async function openPlan() {
    try {
        const target = await selectedNovel();
        if (!target) return;
        assertSameChat(target, getContext());
        await showPlanDialog({ getContext, notice, target });
    } catch (error) {
        notice(error.message || '无法整理续写方向。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

let reviewOpen = false;

async function openReview() {
    if (reviewOpen || autopilotBusy()) return;
    reviewOpen = true;
    try {
        const target = await selectedNovel();
        if (!target) return;
        const context = getContext();
        assertSameChat(target, context);
        await showReviewDialog({
            getContext,
            notice,
            target,
            chapterText: latestChapterReply(context)?.text ?? latestReply(context),
            insertRevision: insertMain,
        });
    } catch (error) {
        notice(error.message || '无法打开独立审稿。', 'error');
    } finally {
        reviewOpen = false;
    }
}

let overviewOpen = false;

async function openOverview() {
    if (overviewOpen) return;
    overviewOpen = true;
    try {
        await showOverviewDialog({ getContext });
    } catch (error) {
        notice(error.message || '无法打开总览。', 'error');
    } finally {
        overviewOpen = false;
    }
}

let lookupOpen = false;

async function openLookup() {
    if (lookupOpen) return;
    lookupOpen = true;
    try {
        // 查到的内容填进输入框：自动写作正用着输入框发指令，这时填进去会跟着下一条指令一起发出去
        await showLookupDialog({ getContext, notice, insertNote: (...args) => (autopilotBusy() ? undefined : insertTemplate(...args)) });
    } catch (error) {
        notice(error.message || '无法打开查原文。', 'error');
    } finally {
        lookupOpen = false;
    }
}

let spiceOpen = false;

// 原作加料不碰对话和世界书（结果只导出成 txt），所以哪个对话里都能开，也不用等自动写作停下
async function openSpice() {
    if (spiceOpen) return;
    spiceOpen = true;
    try {
        await showSpiceDialog({ getContext, notice });
    } catch (error) {
        notice(error.message || '无法打开原作加料。', 'error');
    } finally {
        spiceOpen = false;
    }
}

let adaptOpen = false;

/**
 * 面板「改写原作」：先问手上有没有原作的大纲。有 → 导入大纲弹窗（改写模式）直接粘贴；没有 → 续写弹窗的改写用途，
 * 补档把原作分段读一遍、拼成大纲。两条路最后都把底稿存进当前对话、在这里讨论，
 * 所以当前对话已经属于某部作品或者聊过天时，先新开一个对话（不然底稿和那边的数据混在一起，导入时也会被拒）。
 */
async function openAdapt() {
    if (adaptOpen) return;
    adaptOpen = true;
    try {
        const source = await askAdaptSource(getContext);
        if (!source) return;
        const context = getContext();
        activeChat(context);
        let fresh = !context.chat?.some(message => message.is_user);
        try {
            assertFreshChat(context);
        } catch {
            fresh = false;
        }
        if (!fresh) {
            await context.saveChat();
            await doNewChat();
        }
        if (source === 'paste') {
            await showDraftDialog({ getContext, notice, adapt: true, onImported: () => void refreshStatus(), onInsert: (text, options) => insertMain(text, options) });
        } else {
            adaptOpen = false;
            await openContinuation({ preset: { purpose: 'adapt' } });
        }
    } catch (error) {
        notice(error.message || '无法打开改写原作。', 'error');
    } finally {
        adaptOpen = false;
        void refreshStatus();
    }
}

let closingOpen = false;

async function openCloseVolume() {
    // 收卷后自动写作还会接着往已收卷的卷里写章、定稿，卷回顾和卷末快照都不含这几章
    if (closingOpen || autopilotBusy()) return;
    closingOpen = true;
    try {
        const target = await selectedNovel();
        if (!target) return;
        assertSameChat(target, getContext());
        assertWritable(getContext());
        await showClosingDialog({ getContext, notice, target });
    } catch (error) {
        notice(error.message || '无法打开收卷。', 'error');
    } finally {
        closingOpen = false;
        void refreshStatus();
    }
}

async function openMainModel() {
    try {
        await showMainModelDialog(getContext);
    } catch (error) {
        notice(error.message || '无法打开正文模型。', 'error');
    } finally {
        void refreshStatus({ readState: false });
    }
}

async function openSettings() {
    try {
        await showSettingsDialog(getContext);
    } catch (error) {
        notice(error.message || '无法打开设置。', 'error');
    } finally {
        // 设置里能关掉输入框上方的快捷按钮，关掉弹窗后立刻生效
        void refreshStatus({ readState: false });
    }
}

/** cursorAt：光标放在插入文字里的第几个字符（规划提示词用来停在第一个空位上），不给就放末尾。 */
function insertTemplate(text, cursorAt = null, done = '模板已插入输入框。') {
    const composer = document.getElementById('send_textarea');
    if (!composer || composer.disabled) return notice('请先打开写作对话。', 'warning');
    // 输入框里已有文字时接在后面，不覆盖：作者可能已经先写了一半想法
    if (composer.value.trim()) composer.value += '\n\n';
    const start = composer.value.length;
    composer.value += text;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    composer.focus();
    const cursor = cursorAt === null ? composer.value.length : start + cursorAt;
    composer.setSelectionRange(cursor, cursor);
    notice(done);
}

async function chooseVolumeBook() {
    try {
        activeChat(getContext());
        await assignLorebookToChat();
    } catch (error) {
        notice(error.message || '无法打开世界书选择。', 'error');
    }
    void refreshStatus();
}

async function selectedNovel() {
    const context = getContext();
    const target = activeBook(context);
    if (target) return target;
    const chat = activeChat(context);
    await chooseVolumeBook();
    assertWritingChat(chat, getContext());
    return activeBook(getContext());
}

function latestReply(context) {
    for (let i = context.chat.length - 1; i >= 0; i--) {
        const message = context.chat[i];
        if (message.is_user || message.is_system) continue;
        const text = messageText(context, message);
        if (text) return text;
    }
    return '';
}

function openNextVolume() {
    return openVolumeChat({ first: false });
}

/** 从讨论对话开第一卷：卷号 1，没有上一卷结尾，也不提醒收卷。 */
function openFirstVolume() {
    // 改写原作保留了原作前面一段：卷号从 1、章号接着保留的那一章往下编，走续写卷的开法（新建世界书弹窗里的「开第一卷」也走这里）
    if (readVolume(getContext()).continuation?.kind === 'adapt') return openContinuationVolume();
    return openVolumeChat({ first: true });
}

/** 从续写讨论对话开续写卷：卷号和章号接着原作往下数，带上原作结尾。 */
function openContinuationVolume() {
    return openVolumeChat({ first: true, continuation: true });
}

async function openVolumeChat({ first, continuation = false, light = false }) {
    if (nextVolumePending) return;
    nextVolumePending = true;
    let opened = false;
    try {
        const target = await selectedNovel();
        if (!target) return;
        const context = getContext();
        assertSameChat(target, context);
        // 这份数据下面补存起点快照时直接用：快照本来就是开卷这一刻的书，不用再整本读一遍
        const bookData = await readBook(context, target.name);
        assertNovelBook(bookData);
        if (document.body.dataset?.generating) throw new Error('本轮回复生成完毕后再开新卷。');
        const previous = readVolume(context);
        assertWritable(context, previous);
        if (light && previous.archivedThrough > previous.tidiedThrough) notice('最后几章还没整理，剧情状态停在之前；新对话照常打开，可以在新对话里点「整理并排下一批」前先回这里整理。', 'warning');
        else if (!light && !first && previous.cards.length && !previous.closed) notice('本卷还没收卷，建议先点「收卷」整理进世界书；新卷照常打开。', 'warning');
        // 结尾原文要在离开这个对话之前取，新对话里就拿不到了。
        const previousEnding = first ? '' : endingOf(latestChapterReply(context)?.text ?? '');
        const origin = continuation ? previous.continuation : null;
        const volumeNumber = origin ? (origin.lastVolume ?? 0) + 1 : first ? 1 : previous.volume ? previous.volume + 1 : null;
        // 新卷的起点快照（上一卷末 / 开书时）：以后要重写这一卷，就从这里复制工作副本。
        // 收卷时一般已经存过；没收卷就开新卷、或者是第一卷，在这里补一份。
        // 轻量模式没有回退和重写，不存起点快照
        if (volumeNumber && !light) {
            try {
                if (!await findVolumeEnd(context, target.name, volumeNumber - 1)) {
                    await saveSnapshot(context, target.name, volumeEndLabel(volumeNumber - 1), {
                        kind: 'volumeEnd', volume: volumeNumber - 1, ending: origin ? origin.ending ?? '' : previousEnding,
                        startedThrough: first ? null : previous.startedThrough, lastChapter: first ? origin?.lastChapter ?? 0 : previous.archivedThrough, unclosed: !first && !previous.closed,
                    }, bookData);
                }
            } catch (error) {
                notice(`新卷的起点快照没存上（${error.message}），以后重写这一卷需要用 AI 倒推。`, 'warning');
            }
        }
        assertSameChat(target, getContext());
        await context.saveChat();
        assertSameChat(target, getContext());
        await doNewChat();
        const next = activeChat(getContext());
        if (next.avatar !== target.avatar || next.chatId === target.chatId) throw new Error('酒馆未能打开新的卷对话。');
        opened = true;
        // 新卷对话只继承卷号（+1），大纲和进度从零开始；读不到上一卷卷号就留空让用户填。
        // 续写卷：进度从原作最后一章算起，下一章就是原作之后的那一章；结尾原文用原作的。
        // 轻量模式换对话：章号接着往下数，进度和整理进度都从上一段末尾算起。
        // 卷数据和绑书一起写、只存一次（见 bindBook 的 extra）
        const carried = light ? previous.archivedThrough : origin?.lastChapter ?? 0;
        await bindBook(getContext, next, target.name, { [VOLUME_KEY]: {
            ...emptyVolume(),
            epoch: bookRegistry(getContext(), target.name).epoch,
            volume: volumeNumber,
            previousEnding: origin ? origin.ending ?? '' : previousEnding,
            archivedThrough: carried,
            startedThrough: carried,
            tidiedThrough: light ? previous.tidiedThrough : 0,
            light,
            // 字数校准跟着书走：同一个写作模型，上一卷摸出来的折扣下一卷接着用，不用从头再超几章
            lengthCalibration: previous.lengthCalibration,
        } });
        // 改名放最后：对话 id 会变。上面刚整个存过，改名不用再存一遍
        const renameNote = await nameCurrentChat(getContext, { book: target.name, kind: light ? 'segment' : 'volume', volume: volumeNumber }, { saved: true });
        if (renameNote) notice(renameNote, 'warning');
        if (light) {
            notice(`已开第 ${volumeNumber} 段，接着第 ${carried} 章往下写。下一步：排一批。`, 'success');
            return;
        }
        notice(`已开${origin?.kind === 'plan' ? `第${volumeNumber}卷` : origin?.kind === 'adapt' ? `第一卷（接着原作第 ${carried} 章往下写）` : origin ? '续写卷' : first ? '第一卷' : '新卷'}并沿用「${target.name}」。可点「开卷排纲」开始。`, 'success');
    } catch (error) {
        notice(opened ? `新对话已创建。${error.message}` : error.message || '无法打开新卷对话。', 'error');
    } finally {
        nextVolumePending = false;
        void refreshStatus();
    }
}

let sideOpen = false;

/** 回退、重写、规划这几个弹窗共用的外壳：同一时间只开一个，结束后刷新面板。 */
async function runSide(fallback, task) {
    // 回退、重写、整理进总纲：都按打开时的本卷数据和世界书改，自动写作同时在定稿就会退错、合错
    if (sideOpen || autopilotBusy()) return;
    sideOpen = true;
    try {
        const target = await selectedNovel();
        if (!target) return;
        assertSameChat(target, getContext());
        await task(target);
    } catch (error) {
        notice(error.message || fallback, 'error');
    } finally {
        sideOpen = false;
        void refreshStatus();
    }
}

function openRollback() {
    return runSide('无法打开回退。', async target => {
        assertWritable(getContext());
        await showRollbackDialog({ getContext, notice, target, onReplan: async from => insertMain(await replanTemplate(readVolume(getContext()), from), { form: `重排第${from}章起的大纲` }) });
    });
}

/**
 * 清理这本书的快照和工作副本。在重写对话里打开时绑的是工作副本，按主书名清理（baseBookName），
 * 否则只列出副本自己名下的（什么都没有）。走 runSide：重写、回退正读着快照时不能删。
 */
function openCleanup() {
    return runSide('无法打开清理快照。', target => showCleanupDialog({ getContext, notice, book: baseBookName(target.name) }));
}

/**
 * 新开一个文风对话（可选功能，见 doc/craft/book_style_requirement.md）。照开规划讨论的做法：
 * 存当前对话 → 新开 → 绑书 → 写元数据 → 最后改名（改名后对话 id 就变了）。
 * 一律绑主书：在重写对话里点时对话绑的是工作副本，文风写进副本的话，写正文只按主书读本书设置、
 * 重写合并也保留主书的那份，副本里的文风两头都用不上，而且不报错。
 */
function openVoiceChat({ kind = 'define', after = null } = {}) {
    return runSide('无法开文风对话。', async target => {
        const context = getContext();
        const current = readVolume(context);
        assertWritable(context, current);
        if (document.body.dataset?.generating) throw new Error('本轮回复生成完毕后再开文风对话。');
        const book = baseBookName(target.name);
        await context.saveChat();
        assertSameChat(target, getContext());
        await doNewChat();
        const next = activeChat(getContext());
        if (next.avatar !== target.avatar || next.chatId === target.chatId) throw new Error('酒馆未能打开新的文风对话。');
        await bindBook(getContext, next, book, { [VOLUME_KEY]: {
            ...emptyVolume(),
            role: 'discussion',
            epoch: bookRegistry(getContext(), book).epoch,
            styleChat: { book, kind, from: { chatId: target.chatId, volume: Number.isInteger(current.volume) ? current.volume : null }, refs: [] },
        } });
        const renameNote = await nameCurrentChat(getContext, { book, kind: kind === 'calibrate' ? 'voiceCalibrate' : 'voice' }, { saved: true });
        if (renameNote) notice(renameNote, 'warning');
        if (after) await after(book);
        notice(kind === 'calibrate'
            ? '已开校准文风对话：最近几章正文和统计对比已经放进输入框，看过再发。之后照常用「文风小结」整理，再点「整合进世界书」。'
            : '已开文风对话。输入框上方「规划提示词」里有定文风的几步；要参照别的小说，点面板「文风」里的「参照小说」。定下来后用「文风小结」整理，再点「整合进世界书」。', 'success');
    });
}

/**
 * 校准文风：在写过章的对话里选几章，新开校准对话，把这几章和统计对比作为第一条消息放进输入框。
 * 正文在换对话之前读出来（换了就读不到了），基线等新对话开好再记。
 */
async function openVoiceCalibrate(chapters = chatChapters(getContext())) {
    if (autopilotBusy()) return;
    if (!chapters.length) {
        notice('这个对话里还没有写出来的章节。到写过正文的卷对话里点「本书设置」→「文风对话」→「校准文风」。', 'warning');
        return;
    }
    const picked = await pickCalibrationChapters({ getContext, chapters });
    if (!picked) return;
    const volumeNumber = readVolume(getContext()).volume;
    return openVoiceChat({
        kind: 'calibrate',
        after: async book => {
            // 本书人物条目名：高频词串里去掉人名（读不到书就不去，不挡校准）
            // 主书读一次，人名和附上的本书要求都用它（新对话绑的就是这本主书）；读不到就不去人名，本书要求那边照原来自己再读
            const data = await readBook(getContext(), book).catch(() => null);
            const names = data ? loreNames(data) : [];
            const draft = calibrationDraft(getContext(), book, picked, volumeNumber, names);
            if (draft.baseline) saveVoiceRecord(getContext(), book, { baseline: draft.baseline });
            const note = await voiceRulesNote(getContext, data);
            await insertMain(`${draft.text}\n\n${note}`, { cursorAt: firstBlank(draft.text) });
        },
    });
}

function openVoiceRef() {
    if (autopilotBusy()) return;
    return showVoiceRefDialog({ getContext, notice, insert: text => insertMain(text, { cursorAt: firstBlank(text) }) })
        .catch(error => notice(error.message || '无法打开参照小说。', 'error'));
}

function openVoiceMerge() {
    if (autopilotBusy()) return;
    return showVoiceMergeDialog({ getContext, notice, messages: voiceMessages, isBusy: autopilotBusy, onSaved: () => void refreshStatus() })
        .catch(error => notice(error.message || '无法整合文风。', 'error'));
}

function openSpeech() {
    if (autopilotBusy()) return;
    return showSpeechDialog({ getContext, notice, isBusy: autopilotBusy, onSaved: () => void refreshStatus() })
        .catch(error => notice(error.message || '无法打开人物说话。', 'error'));
}

/** 面板「文风」：在文风对话里给参照小说和整合两个入口，别处新开文风对话 */
function openVoice() {
    if (autopilotBusy()) return;
    const context = getContext();
    const volume = readVolume(context);
    if (!volume.styleChat) {
        // 写过章的对话：问是从头定还是对着写出来的几章校准
        const chapters = volume.role ? [] : chatChapters(context);
        if (chapters.length) return showVoiceStart({ getContext, chapters: chapters.length, onDefine: () => openVoiceChat(), onCalibrate: () => openVoiceCalibrate(chapters) });
        return openVoiceChat();
    }
    return showVoiceHub({ getContext, onRef: openVoiceRef, onMerge: openVoiceMerge, onNew: () => openVoiceChat(), onSpeech: openSpeech });
}

/** 在重写对话里是「合并 / 放弃」，在别的对话里是「开始重写」：弹窗里选第几卷，默认本对话这一卷。 */
function openRewrite() {
    return runSide('无法打开重写。', async target => {
        const volume = readVolume(getContext());
        if (volume.rewrite && !volume.rewrite.merged && !volume.rewrite.abandoned) return showRewriteMergeDialog({ getContext, notice, target });
        assertWritable(getContext(), volume);
        await showRewriteDialog({ getContext, notice, target });
    });
}

function openPlanExtend() {
    return runSide('无法整理进总纲。', target => showPlanExtendDialog({ getContext, notice, target }));
}

/**
 * 在卷对话里：新开一个规划讨论对话。
 * 在讨论对话里（开书讨论、续写讨论、以前的规划讨论）：就在这里接着规划；还没整理完的规划讨论直接打开「整理进总纲」。
 */
function openPlanNext() {
    const volume = readVolume(getContext());
    // 文风对话也是讨论对话：不拦的话会走 openPlanHere，把文风对话改成规划对话
    if (volume.styleChat) {
        notice('这是文风对话，不在这里规划后续卷。到最近写完的那一卷的对话里点「规划后续卷」。', 'warning');
        return;
    }
    if (volume.role === 'discussion') {
        const plan = volume.continuation?.kind === 'plan' ? volume.continuation : null;
        if (plan && (!plan.planned || (stateCache.chatId === getContext().chatId && (stateCache.written ?? 0) <= plan.lastVolume))) return openPlanExtend();
        return openPlanHere();
    }
    return runSide('无法开规划讨论。', async target => {
        const context = getContext();
        const previous = readVolume(context);
        assertWritable(context, previous);
        if (previous.role === 'discussion' || !Number.isInteger(previous.volume)) throw new Error('请在最近写完的那一卷的对话里点（需要知道写到第几卷，可在「本卷大纲」里填卷号）。');
        if (previous.rewrite && !previous.rewrite.merged) throw new Error('重写还没合并，先合并再规划后续卷。');
        if (document.body.dataset?.generating) throw new Error('本轮回复生成完毕后再开规划讨论。');
        if (!previous.closed) notice('本卷还没收卷，建议先收卷（前情提要和卷回顾是规划的依据）；规划讨论照常打开。', 'warning');
        const ending = endingOf(latestChapterReply(context)?.text ?? '');
        await context.saveChat();
        assertSameChat(target, getContext());
        await doNewChat();
        const next = activeChat(getContext());
        if (next.avatar !== target.avatar || next.chatId === target.chatId) throw new Error('酒馆未能打开新的规划对话。');
        // 和续写讨论对话同一个结构：讨论 → 整理进总纲（planned）→ 开新卷（卷号 lastVolume + 1，带上结尾原文）
        await bindBook(getContext, next, target.name, { [VOLUME_KEY]: {
            ...emptyVolume(),
            role: 'discussion',
            epoch: bookRegistry(getContext(), target.name).epoch,
            continuation: { kind: 'plan', title: target.name, lastVolume: previous.volume, lastChapter: 0, lastChapterTitle: '', ending, planned: false },
        } });
        const renameNote = await nameCurrentChat(getContext, { book: target.name, kind: 'plan', volume: previous.volume + 1 }, { saved: true });
        if (renameNote) notice(renameNote, 'warning');
        // 下一卷还只是粗纲的话，提示用「细化分卷」（读不到总纲就按普通规划提示）
        let rough = null;
        try {
            rough = outlineVolumeRough(await readBook(getContext(), target.name), previous.volume + 1);
        } catch {
            rough = null;
        }
        notice(rough
            ? `已开规划讨论对话。总纲里第 ${previous.volume + 1} 卷还只是粗纲：用输入框上方「规划提示词」里的「细化分卷」把它写全，定下来后点「整理进总纲」。`
            : `已开规划讨论对话。和 AI 聊聊第 ${previous.volume + 1} 卷往后想怎么写，定下来后点「整理进总纲」；在别处写好了后续卷大纲的，直接点「整理进总纲」选「导入写好的后续卷大纲」。`, 'success');
    });
}

/**
 * 在讨论对话里接着规划后续卷：开书时的讨论里常有当时没用上的伏笔和结局设想，作者想接着那些聊。
 * 记下此刻的消息位置（planFrom）：之后的才是本次讨论，之前的整理时只作参考，
 * 否则开书时被推翻、或写作中改掉的想法会被当成新定案写回总纲。
 */
function openPlanHere() {
    return runSide('无法开始规划。', async target => {
        const context = getContext();
        assertWritable(context);
        if (document.body.dataset?.generating) throw new Error('本轮回复生成完毕后再开始规划。');
        const found = await writtenSoFar(context, target.name);
        if (!found.volume) throw new Error('这本书还没有收卷过的卷（世界书里没有卷回顾，也没有卷末快照）：先把第一卷写完并收卷；还没开写的话点「开第一卷」。');
        assertSameChat(target, getContext());
        const answer = await context.Popup.show.input(
            '在这个对话里规划后续卷',
            `<p>按世界书判断，这本书已经写到第 ${found.volume} 卷（按卷回顾和卷末快照算，没收卷的卷不算）。不对的话改成实际写完的卷号。</p>
            <p>从现在起和 AI 讨论的内容算作这次规划；前面的讨论「整理进总纲」时只作参考，写作中改掉的设想不会被改回去。已经先聊过后续卷了也不要紧：「整理进总纲」里可以把起点往前选。</p>`,
            String(found.volume),
        );
        if (answer === null || answer === undefined || answer === false) return;
        const written = Number.parseInt(String(answer).trim(), 10);
        if (!Number.isInteger(written) || written < 1) throw new Error('卷号要填正整数。');
        const ending = written === found.volume ? found.ending : String((await findVolumeEnd(getContext(), target.name, written, found.names))?.meta?.ending ?? '');
        const live = getContext();
        assertSameChat(target, live);
        await writeVolume(live, {
            ...readVolume(live),
            role: 'discussion',
            epoch: bookRegistry(live, target.name).epoch,
            continuation: { kind: 'plan', title: target.name, lastVolume: written, lastChapter: 0, lastChapterTitle: '', ending, planned: false, planFrom: live.chat.length },
        });
        notice(`可以在这里接着聊第 ${written + 1} 卷往后怎么写了，定下来后点「整理进总纲」。${ending ? '' : `没找到第 ${written} 卷末的快照，开第 ${written + 1} 卷时不会带上一卷的结尾原文。`}`, ending ? 'success' : 'warning');
    });
}

async function openNewBook() {
    if (newBookOpen) return;
    newBookOpen = true;
    try {
        const context = getContext();
        await showNewBookDialog({ getContext, notice, chat: activeChat(context), latestReply: latestReply(context), onOpenFirstVolume: openFirstVolume });
    } catch (error) {
        notice(error.message || '无法打开新建小说世界书。', 'error');
    } finally {
        newBookOpen = false;
        void refreshStatus();
    }
}

async function openArchive() {
    if (archiveOpen || autopilotBusy()) return;
    if (isLightChat()) {
        notice('轻量模式不用逐章定稿：写完一批点「整理并排下一批」。', 'info');
        return;
    }
    archiveOpen = true;
    try {
        const target = await selectedNovel();
        if (!target) return;
        const context = getContext();
        assertWritable(context);
        // 打开时读到的这本书也交给定稿弹窗：它打开时要算常驻字数，不用再整本读一遍
        const openedBook = await readBook(context, target.name);
        const original = findState(openedBook);
        assertSameChat(target, getContext());
        // 审完稿再来归档时，最近一条回复是审稿意见；优先取最近一条以章号开头的回复。
        const reply = latestChapterReply(context);
        const initialText = reply?.text ?? latestReply(context);
        // 正文结尾附带的【定稿资料】：有就交给定稿弹窗直接用，剧情状态不再单独请求
        const initialTail = reply?.tail ?? null;
        const volume = readVolume(context);
        const expected = nextCard(volume);
        const stateInReply = getSettings(context).stateInReply === true;
        // 有写完没定稿的章（攒章定稿）：这几章连同刚写好的这一章一起定稿
        const pending = unfinalized(volume);
        if (pending) {
            const to = reply && expected && reply.number === expected.number ? reply.number : pending.to;
            const chapters = chapterTexts(context.chat, pending.from, to, message => messageText(context, message));
            const missing = [];
            for (let number = pending.from; number <= to; number++) if (!chapters.some(item => item.number === number)) missing.push(number);
            if (missing.length) notice(`聊天里找不到第 ${missing.join('、')} 章的正文（可能被删了），这次只定稿找得到的几章。`, 'warning');
            const last = chapters.at(-1)?.number ?? to;
            const batch = chapters.length > 1 ? { from: chapters[0].number, to: last } : null;
            const card = volume.cards.find(item => item.number === last);
            await showFinalizeDialog({
                getContext, notice, target, original, openedBook,
                initialText: chapters.map(item => item.text.trim()).join('\n\n') || initialText,
                // 正文结尾附带的【定稿资料】是逐章写的，一起定稿时不拿某一章的来当整批的剧情状态
                initialTail: batch ? null : initialTail,
                stateInReply: batch ? false : stateInReply,
                defaultChapter: card ? chapterLabel(volume, { ...card, title: '' }) : `第${last}章`,
                batch,
            });
            return;
        }
        const defaultChapter = chapterFromHeading(initialText) || (expected ? chapterLabel(volume, { ...expected, title: '' }) : '');
        await showFinalizeDialog({ getContext, notice, target, original, openedBook, initialText, initialTail, stateInReply, defaultChapter });
    } catch (error) {
        notice(error.message || '无法打开定稿归档。', 'error');
    } finally {
        archiveOpen = false;
        void refreshStatus();
    }
}

/**
 * 版本号直接读本扩展自己的 manifest.json，不在代码里另写一份：两处各写一份迟早会对不上，
 * 那样界面上的版本号就失去了「确认加载的是新包」的意义。
 * no-store 避免浏览器拿缓存里的旧 manifest。
 */
async function showVersion(target) {
    try {
        const response = await fetch(new URL('./manifest.json', import.meta.url), { cache: 'no-store' });
        const manifest = await response.json();
        target.setVersion(String(manifest.version ?? ''), hostName());
    } catch (error) {
        console.warn('[novel-writing-workflow] 读取版本号失败。', error);
    }
}

function makeButton(text, callback) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button';
    button.textContent = text;
    button.addEventListener('click', callback);
    return button;
}

function mount() {
    const settings = document.getElementById('extensions_settings2');
    if (settings && !document.getElementById(PANEL_ID)) {
        const handlers = panelHandlers = {
            startBook: openStart,
            fromNovel: openFromNovel,
            redo: openRedo,
            chooseBook: chooseVolumeBook,
            archive: openArchive,
            nextVolume: openNextVolume,
            outline: openOutline,
            closeVolume: openCloseVolume,
            settings: openSettings,
            enable: togglePlugin,
            guide: () => void showGuideDialog(getContext).catch(error => notice(error.message || '无法打开上手指南。', 'error')),
            keep: openKeep,
            usage: () => void showUsageDialog({ getContext, notice }).catch(error => notice(error.message || '无法打开用量统计。', 'error')),
            mainModel: openMainModel,
            '开卷排纲': async () => insertMain(await outlineTemplate(readVolume(getContext())), { form: '开卷排纲' }),
            bookRules: openBookRules,
            threads: openThreads,
            looks: openLooks,
            upgrade: openUpgrade,
            arrangeBatch,
            tidy: openTidy,
            nextSegment: openNextSegment,
            '写本章': writeChapter,
            markDone: markDoneManual,
            '独立审稿': openReview,
            autopilot: openAutopilot,
            lookup: openLookup,
            overview: openOverview,
            planNext: openPlanNext,
            voice: openVoice,
            planPrompt: insertPlanPrompt,
        };
        panel = buildPanel(handlers);
        autopilot = createAutopilot({
            getContext,
            notice,
            buildInstruction: chapterInstruction,
            prepareMain,
            assertWritable,
            onChange: () => void refreshStatus({ readState: false }),
            setProgress: text => chips?.setAuto(text),
            isLight: () => isLightChat(),
        });
        settings.append(panel.root);
        void showVersion(panel);
        const problems = compatibilityProblems();
        panel.setCompat(problems);
        if (problems.length) console.warn('[novel-writing-workflow] 酒馆版本缺少的能力：', problems);

        const { eventSource, eventTypes } = getContext();
        // 切对话、改全局世界书设置：马上全量刷新，不能拖 —— 注入要立刻换成这个对话的，晚一点发出去的就是上一卷的章节卡
        for (const type of [eventTypes.CHAT_CHANGED, eventTypes.WORLDINFO_SETTINGS_UPDATED]) {
            if (type) eventSource.on(type, () => void refreshStatus());
        }
        if (eventTypes.CHAT_CHANGED) eventSource.on(eventTypes.CHAT_CHANGED, remindOff);
        if (eventTypes.WORLDINFO_UPDATED) eventSource.on(eventTypes.WORLDINFO_UPDATED, (name, data) => void refreshStatus(worldInfoRefresh(name, data)));
        // 换了连接、模型：面板「正文模型」那一行跟着变（这些事件不会触发对话刷新）。切连接时会连着来好几个，合成一次
        const connectionEvents = [eventTypes.CHATCOMPLETION_MODEL_CHANGED, eventTypes.ONLINE_STATUS_CHANGED, eventTypes.CONNECTION_PROFILE_LOADED, eventTypes.MAIN_API_CHANGED];
        for (const type of connectionEvents) {
            if (type) eventSource.on(type, refreshLightSoon);
        }
        // 现成世界书开书的讨论：发出新消息、重新生成之前按最新的讨论重算要带哪些条目（同步算，原书已经缓存好）
        for (const type of [eventTypes.MESSAGE_SENT, eventTypes.GENERATION_STARTED]) {
            if (type) eventSource.on(type, () => {
                try {
                    // 不管这个对话是不是现成世界书开书都要算：不是的话就是清掉，万一有残留的注入也不会带进去
                    const live = getContext();
                    if (live.chat) applyFromBookInjection(live, readVolume(live));
                } catch (error) {
                    console.warn('[novel-writing-workflow] 更新原书设定注入失败', error);
                }
            });
        }
        // 「放在提示词里」的注入兜底（见 prompt-guard.js）：只管正式生成（GENERATION_STARTED 之后那一次），
        // 插件自己跟随当前连接发的请求（generateRaw）也会触发 PROMPT_READY，那些请求自带资料，不能再塞一份底稿。
        // 底稿现算不读注入：刚导入完马上发消息时，刷新可能还没跑完，注入还是空的
        let generationPending = false;
        if (eventTypes.GENERATION_STARTED) eventSource.on(eventTypes.GENERATION_STARTED, (_type, _options, dryRun) => { generationPending = !dryRun; });
        for (const type of [eventTypes.GENERATION_ENDED, eventTypes.GENERATION_STOPPED]) {
            if (type) eventSource.on(type, () => { generationPending = false; });
        }
        if (eventTypes.CHAT_COMPLETION_PROMPT_READY) {
            eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, data => {
                if (!generationPending || data?.dryRun) return;
                generationPending = false;
                try {
                    const live = getContext();
                    if (!live.chat || !pluginOn(live)) return;
                    const added = ensureInjections(data?.chat, [draftPrompt(live), live.extensionPrompts?.[WB_INJECT_KEY]?.value]);
                    if (added) console.info(`[novel-writing-workflow] 预设里没有 Main Prompt，酒馆没带上插件的 ${added} 段资料（底稿 / 原书设定），已补进请求`);
                } catch (error) {
                    console.warn('[novel-writing-workflow] 检查底稿注入失败', error);
                }
            });
        }
        watchMainUsage(getContext);
        // 对话里的回复显示为空时说明原因。只管插件的对话（绑了书，或有卷数据的讨论 / 开书对话），别的角色扮演对话不打扰
        watchBlankReplies(getContext, {
            shouldCheck: context => pluginOn(context) && !!(context.chatMetadata?.[METADATA_KEY] || context.chatMetadata?.[VOLUME_KEY]),
            hiddenByRegex: hiddenByDisplayRegex,
            notify: message => globalThis.toastr?.warning?.(message, '小说写作助手', { escapeHtml: true, timeOut: 20000, extendedTimeOut: 10000 }),
        });
        const messageEvents = [eventTypes.MESSAGE_RECEIVED, eventTypes.MESSAGE_EDITED, eventTypes.MESSAGE_DELETED, eventTypes.MESSAGE_SWIPED, eventTypes.MESSAGE_UPDATED];
        for (const type of messageEvents) {
            if (type) eventSource.on(type, refreshLightSoon);
        }
        // 正则引擎加载完再刷一次：章号识别要用到它（回复开头可能是预设的状态栏）。
        void refreshStatus();
        void loadRegexEngine().then(() => refreshStatus({ readState: false }));
    }

    // 输入框上方的快捷按钮：插在输入行前面，和其他预设、插件的按钮挨着
    const sendForm = document.getElementById('send_form');
    if (panel && sendForm && !document.getElementById(CHIPS_ID)) {
        chips = buildChipBar(panelHandlers);
        const inputRow = document.getElementById('nonQRFormItems');
        if (inputRow?.parentElement === sendForm) inputRow.before(chips.root);
        else sendForm.prepend(chips.root);
        document.body.append(chips.popover, chips.promptMenu);
        void refreshStatus({ readState: false });
    }

    const composerActions = document.getElementById('leftSendForm');
    if (composerActions && !document.getElementById(ARCHIVE_BUTTON_ID)) {
        const button = makeButton('', openArchive);
        button.id = ARCHIVE_BUTTON_ID;
        // 上面那次刷新跑的时候这个图标还没挂上，这里自己看一眼总开关
        button.hidden = !pluginOn(getContext());
        button.title = '定稿归档：用本章定稿更新「当前剧情状态」';
        button.setAttribute('aria-label', button.title);
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-book-bookmark';
        icon.setAttribute('aria-hidden', 'true');
        button.append(icon);
        composerActions.append(button);
    }
}

// 弹窗里文本框多，滚轮停在框上时滚整个弹窗，见 wheel.js
installWheelPassThrough();

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
else mount();
