// 取讨论对话里消息附件（酒馆输入框左边「附加文件」传上去的）的内容，交给 discussion.js 的 discussionTranscript 拼进讨论记录。
//
// 为什么要单独取：酒馆把附件存成服务器上的文件，消息里只记链接（extra.files[].url），正常聊天时每轮现取现拼到消息前面。
// 插件读讨论只看 message.mes，附件内容根本不在里面 —— 作者把别处写好的大纲当附件传进来讨论几轮再建书，
// 整理定案时那份大纲整份丢掉，还不报错。
//
// 酒馆的 getFileAttachment 没挂在 getContext 上，这里照它的做法直接 GET 那个链接。
// 附件文件名带时间戳、传上去就不会再变，按链接缓存，一个弹窗里反复整理不用重复下载。
import { attachedMessages } from './discussion.js';

const cache = new Map();

async function fileText(context, file) {
    if (typeof file.text === 'string' && file.text.trim()) return file.text;
    if (cache.has(file.url)) return cache.get(file.url);
    const response = await fetch(file.url, { method: 'GET', headers: context.getRequestHeaders?.() ?? {} });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    cache.set(file.url, text);
    return text;
}

/**
 * 读出讨论范围里所有附件。返回：
 * - files：Map<消息对象, [{ name, text }]>，直接传给 discussionTranscript 的 files；
 * - count / chars：读到了几个、共多少字；
 * - failed：读不到的文件名（文件被删了、网络断了），弹窗里要提醒作者手动补，不能悄悄当没有。
 * 一个失败不影响别的。
 */
export async function loadAttachments(context, range = {}) {
    const files = new Map();
    const failed = [];
    let count = 0;
    let chars = 0;
    for (const { message, files: refs } of attachedMessages(context.chat ?? [], range)) {
        const loaded = [];
        for (const ref of refs) {
            const name = String(ref.name || '未命名');
            try {
                const text = String(await fileText(context, ref) ?? '');
                if (!text.trim()) continue;
                loaded.push({ name, text });
                count++;
                chars += [...text].length;
            } catch (error) {
                console.warn(`[novel-writing-workflow] 读不到附件《${name}》。`, error);
                failed.push(name);
            }
        }
        if (loaded.length) files.set(message, loaded);
    }
    return { files, count, chars, failed };
}

/**
 * 弹窗里的附件说明：读到了几个、哪些没读到。没有附件返回空串。
 * suggestDraft：普通开书时附件多半是整份写好的大纲，提醒改走「导入已有大纲」——
 * 整理定案会把大纲重新概括一遍，措辞细节会丢；导入的底稿按节原文拼进总纲。
 */
export function attachmentNote(result, { suggestDraft = false } = {}) {
    if (!result || (!result.count && !result.failed.length)) return '';
    const parts = [];
    if (result.count) parts.push(`本对话有 ${result.count} 个附件（约 ${result.chars} 字），整理时会和讨论一起读进去，当作你上传的资料。`);
    if (result.failed.length) parts.push(`附件${result.failed.map(name => `《${name}》`).join('')}读不到（文件可能已被删掉），整理时不会带上：需要的话把内容直接贴进对话或下面的资料框。`);
    if (suggestDraft && result.count) {
        parts.push('附件如果是一整份写好的大纲，更稳的做法是点面板「开新书」，选「导入已有大纲」：整理定案会把大纲重新概括一遍，原来的措辞和细节可能丢；导入的底稿只改讨论里定下的地方，分卷大纲按原文拼进总纲。');
    }
    return parts.join('');
}
