// 弹窗里花钱生成、还没写回的结果：存进本对话的元数据，关掉弹窗再打开时接着用，不用重新请求。
// 收卷、整理进总纲、审稿、查原文、故事线整理、回退和重写的倒推、轻量整理与升级、文风合并、体检的写作要求整理共用这一套；
// 定稿（finalize-draft.js）、新建世界书（newbook-state.js）、续写和加料（IndexedDB）各有自己的一套，早就有了，不并进来。
//
// 为什么存聊天元数据：和定稿草稿同一个理由，手机刷新、切后台被杀都会丢内存里的东西；元数据跟着对话存在服务器上，换设备也在。
// 单独一个键、不放进本卷数据：回退、重写会整份复制或改写本卷数据，没写回的结果不该跟着走。
//
// 存一次就是把整个对话上传一遍（saveMetadata），所以只在三个时候存：结果回来时、关弹窗时手改过内容、写回后要清掉时。
// 各弹窗存的是模型的回复加作者改过的地方，不存世界书原文（总纲几万字，存了以后每次保存对话都要带着传）：
// 原文只存指纹，恢复时按现在的世界书重新解析一遍，指纹对不上的那几项另作提醒。
import { activeBook } from './world-state.js';
import { sourceKey } from './newbook-state.js';

export const RESULTS_KEY = 'novel_writing_workflow_results';

export { sourceKey };

// 关掉弹窗时还没回来的请求：结果照样会存，这时重新打开要等它，而不是再发一次。只在内存里，刷新页面后请求本来就断了
const running = new Map();

function identity(context) {
    try {
        const book = activeBook(context);
        if (book) return { key: `${book.avatar}|${book.chatId}`, book: book.name };
        // 用现成世界书开书时对话还没绑书
        const character = context.characters?.[context.characterId];
        return character?.avatar && context.chatId ? { key: `${character.avatar}|${context.chatId}`, book: '' } : null;
    } catch {
        return null;
    }
}

/** 存着的时间，给「已恢复上次的结果」那句用 */
export function savedTime(saved) {
    return saved?.at ? new Date(saved.at).toLocaleString() : '';
}

/**
 * 一个弹窗一份。kind 是存放的名字；collect() 返回现在要存的内容（没有结果时返回 null）；
 * busy() 为真时关弹窗不存：请求还没回来，界面上是半截状态，等它回来自己会存。
 */
export function createKeeper({ getContext, kind, collect, busy = () => false }) {
    const opened = identity(getContext());
    const runKey = opened ? `${opened.key}|${kind}` : null;
    // 打开那一刻就取：恢复时弹窗自己也会登记请求
    let pending = runKey ? running.get(runKey) ?? null : null;
    let finished = false;
    let last = '';

    // chatMetadata 会被整个换成新对象，每次都要重新 getContext，不能留着旧的 context 用
    const same = context => {
        const now = identity(context);
        return Boolean(opened && now && now.key === opened.key && now.book === opened.book);
    };
    const all = context => {
        const value = context.chatMetadata?.[RESULTS_KEY];
        return value && typeof value === 'object' ? value : {};
    };

    function read() {
        const context = getContext();
        if (!same(context)) return null;
        const saved = all(context)[kind];
        return saved && typeof saved === 'object' && saved.book === opened.book ? saved : null;
    }

    async function save() {
        if (finished) return;
        const value = collect();
        if (!value) return;
        const text = JSON.stringify(value);
        // 没改过就不存：每存一次都要上传整个对话
        if (text === last) return;
        const context = getContext();
        // 弹窗开着时切走了对话，就不往别的对话里存
        if (!same(context)) return;
        context.updateChatMetadata({ [RESULTS_KEY]: { ...all(context), [kind]: { ...value, book: opened.book, at: new Date().toISOString() } } });
        last = text;
        try {
            await context.saveMetadata();
        } catch (error) {
            // 内存里已经有了，下次保存对话会一起写下去；关弹窗时再试一次
            last = '';
            console.warn('[novel-writing-workflow] 保存弹窗结果失败。', error);
        }
    }

    /**
     * 写回之后（或者那份结果已经用不上时）清掉，只改内存：紧接着本来就要保存对话的地方用它，少上传一遍。
     * 之后关弹窗不会再把它存回去；弹窗没关、又重新请求了一次的，新结果照常存（见 run）
     */
    function drop() {
        finished = true;
        const context = getContext();
        if (!same(context) || !(kind in all(context))) return false;
        const { [kind]: _dropped, ...rest } = all(context);
        context.updateChatMetadata({ [RESULTS_KEY]: Object.keys(rest).length ? rest : null });
        return true;
    }

    /** 清掉并马上保存：后面没有别的保存跟着时用，不然刷新页面后又会把写回过的结果恢复出来 */
    async function clear() {
        if (!drop()) return;
        try {
            await getContext().saveMetadata();
        } catch (error) {
            console.warn('[novel-writing-workflow] 清除弹窗结果失败。', error);
        }
    }

    /** 把一次请求（发出去到结果存好）登记下来。task 自己处理报错，没成功时返回报错文字 */
    async function run(task) {
        finished = false;
        const work = Promise.resolve().then(task);
        if (runKey) running.set(runKey, work);
        try {
            return await work;
        } finally {
            if (runKey && running.get(runKey) === work) running.delete(runKey);
        }
    }

    /**
     * 打开弹窗时调用：有还没回来的请求就等它，然后有存着的结果就恢复。
     * lock(true / false) 锁住和放开按钮，note(文字) 写状态，restore(saved) 把结果填回界面
     */
    async function open({ lock, note, restore }) {
        let failed = '';
        if (pending) {
            const before = read()?.at;
            lock(true);
            note('上次关掉弹窗时请求还没回来，正在等它，不用重新点…');
            try {
                failed = String(await pending ?? '');
            } catch (error) {
                failed = error?.message || '请求失败';
            }
            pending = null;
            lock(false);
            const after = read()?.at;
            if (!failed && (!after || after === before)) failed = '没有拿到结果';
        }
        const saved = read();
        if (saved) {
            lock(true);
            try {
                await restore(saved);
                const value = collect();
                last = value ? JSON.stringify(value) : '';
            } catch (error) {
                note(`恢复上次的结果失败：${error.message || error}`);
            } finally {
                lock(false);
            }
        }
        if (failed) note(`关掉弹窗前发出的那次请求没成功：${failed}${saved ? '。下面是再上一次的结果' : ''}`);
    }

    /** 关掉弹窗之后调用：手改过的内容补存一次 */
    async function close() {
        if (!busy()) await save();
    }

    return { read, save, drop, clear, run, open, close };
}
