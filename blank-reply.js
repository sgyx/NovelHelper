// 对话里的回复显示为空时，提示作者是哪种原因。
//
// 正文由酒馆自己生成（插件只往输入框里塞指令），回复空了插件拿不到接口原文，弹窗里的「查看模型原始输出」也管不到。
// 作者看到的现象都一样：接口监控里明明有数据，对话里一片空白；但原因有几种，办法完全不同：
// 关正则治不了思考吞正文，调长度治不了没收尾的 HTML 标签。所以按酒馆存下的消息分开说。
// 只看酒馆已经存好的东西（消息原文、思考块、页面上显示的文字），不另外发请求。

/**
 * 判断一条刚显示出来的回复为什么是空的；不空（或看不出来）返回 null。
 * - shown：页面上这条消息显示出来的文字；读不到页面（null）时只按消息原文判断，原文有字就不报。
 * - mes：酒馆存下的消息原文（已经过普通正则、去掉了解析出来的思考块）。
 * - reasoning / reasoningType：消息上的思考块和来源（酒馆的 ReasoningType：model = 接口单独返回的思考，parsed = 酒馆按标签从正文里拆出来的）。
 * - hiddenByRegex：原文过一遍「仅显示」正则后是否空了，只在原文有字、页面却空着时才会用到。
 * 返回：'regex' 正则藏光了 / 'html' 页面渲染吞了 / 'parsed' 按标签拆成了思考 / 'thinking' 接口只回了思考 / 'empty' 什么都没有
 */
export function blankReplyReason({ shown = null, mes = '', reasoning = '', reasoningType = '', hiddenByRegex = false } = {}) {
    if (shown !== null && String(shown).trim()) return null;
    const text = String(mes ?? '').trim();
    // 「...」是酒馆流式生成开始前的占位，不是模型的回复
    if (text && text !== '...') {
        if (shown === null) return null;
        return hiddenByRegex ? 'regex' : 'html';
    }
    if (String(reasoning ?? '').trim()) return reasoningType === 'parsed' ? 'parsed' : 'thinking';
    return 'empty';
}

const HEAD = '这条回复在对话里是空的。';

/**
 * 给作者看的提示。trimSentences：酒馆开着「去掉不完整的句子」，只有这时才提这一条，免得让作者去查一个没开的开关。
 * 写本章的回复空了，插件也认不出这一章（认章读的就是页面上看到的正文），所以统一叫作者重新生成，不要手动补。
 */
export function blankReplyNotice(reason, { trimSentences = false } = {}) {
    switch (reason) {
        case 'regex':
            return `${HEAD}模型其实回了内容（点这条消息的编辑能看到原文），是显示时被正则藏光了。多半是预设的「仅显示」正则要求正文包在某个外壳里（比如 <content>），模型这次没按格式写。重新生成一次；经常这样的话，到正则扩展里看是哪一条把整段去掉了。`;
        case 'html':
            return `${HEAD}模型其实回了内容（点这条消息的编辑能看到原文），是页面显示不出来。多半是回复里有没收尾的 HTML 标签或注释（比如 <!-- 、<details>、<style>），后面的内容都被浏览器吞了。点编辑把那个标签删掉或补全就能看到。`;
        case 'parsed':
            return `${HEAD}整条回复都被酒馆当成了思考过程，内容在消息上方折叠的思考块里。可能是模型开头写了思考标签（比如 <think>），收尾标签没写或写得不一样，后面就全算成了思考；也可能是思考就把最大回复长度用完了，正文还没开始写。请到「高级格式 → 推理」核对自动解析的前后缀和模型实际用的标签是否一致，再把最大回复长度调大后重新生成。`;
        case 'thinking':
            return `${HEAD}模型这次只返回了思考，没有正文（思考内容在消息上方折叠的思考块里）。多半是最大回复长度不够，思考就用完了，正文还没开始写。把最大回复长度调大后重新生成。`;
        case 'empty': {
            const trim = trimSentences ? '你开着「去掉不完整的句子」，回复里如果没有句号这类结尾标点，酒馆会把它删光，可以先关掉试试；' : '';
            return `${HEAD}酒馆没拿到任何正文。如果接口监控里看得到内容：${trim}关掉流式输出再生成一次，正常了就是这个接口的流式格式酒馆读不懂。监控里也是空的，就是模型这次真的没回，重新生成即可。`;
        }
        default:
            return '';
    }
}

// 只管作者自己发起的生成：首条消息、代写用户发言不算
const CHECKED_TYPES = new Set(['normal', 'regenerate', 'swipe', 'continue', undefined, '']);

/**
 * 在 index.js 里注册一次。用 CHARACTER_MESSAGE_RENDERED：流式和非流式都在消息画到页面上、
 * 酒馆按标签拆完思考块（它挂在 MESSAGE_RECEIVED 上，先于这个事件）之后才发，这时页面上的文字就是作者看到的。
 * - shouldCheck(context)：只在插件管的对话里检查（绑了书的对话），别的角色扮演对话不打扰。
 * - hiddenByRegex(context, text)：原文过「仅显示」正则后是否空了（textfilter.js 里有正则引擎）。
 * - notify(message)：弹提示。
 */
export function watchBlankReplies(getContext, { shouldCheck, hiddenByRegex, notify }) {
    const { eventSource, eventTypes } = getContext();
    if (!eventTypes?.CHARACTER_MESSAGE_RENDERED) return;
    // 作者点了停止，回复是空的很正常，不提示
    let stopped = false;
    if (eventTypes.GENERATION_STARTED) eventSource.on(eventTypes.GENERATION_STARTED, (_type, _options, dryRun) => { if (!dryRun) stopped = false; });
    if (eventTypes.GENERATION_STOPPED) eventSource.on(eventTypes.GENERATION_STOPPED, () => { stopped = true; });
    // 流式出错时酒馆会对同一条消息再发一次，同一条只提示一次
    let lastWarned = null;
    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, (messageId, type) => {
        try {
            if (stopped || !CHECKED_TYPES.has(type)) return;
            const context = getContext();
            const chat = context.chat ?? [];
            const id = Number(messageId);
            // 只看最后一条：翻页加载旧消息也会画消息，那些不是刚生成的
            if (!Number.isInteger(id) || id !== chat.length - 1) return;
            const message = chat[id];
            if (!message || message.is_user || message.is_system) return;
            if (message.extra?.image || message.extra?.media?.length) return;
            if (!shouldCheck(context)) return;
            const node = globalThis.document?.querySelector?.(`#chat .mes[mesid="${id}"] .mes_text`);
            const shown = node ? node.textContent : null;
            const reason = blankReplyReason({
                shown,
                mes: message.mes,
                reasoning: message.extra?.reasoning,
                reasoningType: message.extra?.reasoning_type,
                hiddenByRegex: shown !== null && !String(shown).trim() && String(message.mes ?? '').trim() ? hiddenByRegex(context, message.mes) : false,
            });
            if (!reason) return;
            const key = `${context.getCurrentChatId?.() ?? ''}|${id}|${message.swipe_id ?? 0}`;
            if (key === lastWarned) return;
            lastWarned = key;
            console.warn(`[novel-writing-workflow] 对话第 ${id} 条回复显示为空，原因判断：${reason}`);
            notify(blankReplyNotice(reason, { trimSentences: !!context.powerUserSettings?.trim_sentences }));
        } catch (error) {
            console.warn('[novel-writing-workflow] 检查空回复失败', error);
        }
    });
}
