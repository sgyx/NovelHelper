// 定稿弹窗的草稿：生成结果存进本对话的元数据，关掉弹窗再打开时恢复，不用重新请求。
//
// 为什么存聊天元数据而不是内存：手机上刷新页面、切到后台被系统杀掉都会丢内存里的东西；
// 元数据跟着对话文件存在服务器上，换设备打开同一个对话也在。
// 单独一个键、不放进本卷数据：回退、重写这些流程会整份复制或改写本卷数据，草稿不该跟着走。
export const DRAFT_KEY = 'novel_writing_workflow_finalize_draft';

export function readDraft(context) {
    const draft = context.chatMetadata?.[DRAFT_KEY];
    return draft && typeof draft === 'object' && typeof draft.manuscript === 'string' && draft.manuscript ? draft : null;
}

/**
 * 草稿还能不能用：必须是同一本书，而且剧情状态还是生成时的那一版。
 * 期间定稿过别的章、恢复过历史版本、回退过，旧状态就变了，草稿里的新状态是在过期的基础上算的。
 */
export function draftUsable(draft, book, oldState) {
    return Boolean(draft) && draft.book === book && String(draft.oldState ?? '') === String(oldState ?? '');
}

export async function saveDraft(context, draft) {
    context.updateChatMetadata({ [DRAFT_KEY]: draft });
    await context.saveMetadata();
}

export async function clearDraft(context) {
    if (!context.chatMetadata?.[DRAFT_KEY]) return;
    context.updateChatMetadata({ [DRAFT_KEY]: null });
    await context.saveMetadata();
}
