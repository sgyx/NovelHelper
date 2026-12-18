// 插件新建的对话按「书名 + 卷号」命名。纯逻辑，不碰酒馆接口，方便单独测试。
//
// 酒馆默认的对话名是「角色名 - 2026-11-30@10h34m17s494ms」，写到十几卷、加上规划、重写、回退分支，
// 聊天列表里一排时间戳，找某一卷只能一个个点开看。

/**
 * 酒馆自动起的名字：新对话「角色名 - 2026-11-30@10h34m…」（旧版是「2023-5-12 @21h 32m…」），
 * 分支在后面加「 - Branch #1」。只改这种；用户自己起过名的对话不动。
 */
export function isDefaultChatName(name) {
    const text = String(name ?? '');
    // 已经改过名的对话再建分支，酒馆起的名字是「半山私语 第3卷 - Branch #1」，也算默认名
    return /\d{4}-\d{1,2}-\d{1,2}\s?@\s?\d{1,2}h\s?\d{1,2}m/.test(text) || /\s-\sBranch #\d+$/.test(text);
}

/**
 * kind：volume 卷对话 / plan 规划讨论 / rewrite 重写对话 / branch 回退后的分支 /
 * discussion 开书讨论 / continuation 续写讨论 / segment 轻量模式的一段（light.js：没有卷，一个对话写满就换下一段）/
 * voice / voiceCalibrate 文风对话（定、校准这本书的文风，见 voice-dialog.js）。
 */
export function chatTitle({ book, kind, volume = null, chapter = null }) {
    const name = String(book ?? '').trim();
    const vol = Number.isInteger(volume) && volume > 0 ? `第${volume}卷` : '';
    switch (kind) {
        case 'plan': return `${name} 规划${vol ? `${vol}起` : '后续卷'}`;
        case 'rewrite': return `${name} 重写${vol || '本卷'}`;
        case 'branch': return `${name} ${vol ? `${vol} ` : ''}第${chapter}章起重写`;
        case 'discussion': return `${name} 开书讨论`;
        case 'continuation': return `${name} 续写讨论`;
        case 'voice': return `${name} 定文风`;
        case 'voiceCalibrate': return `${name} 校准文风`;
        case 'segment': return `${name} 第${Number.isInteger(volume) && volume > 0 ? volume : 1}段`;
        default: return `${name} ${vol || '新卷'}`;
    }
}

/** 重名时加「(2)」「(3)」：同一卷开过两次、回退过两次都会撞名，酒馆遇到重名会直接拒绝改名。 */
export function uniqueChatName(base, existing) {
    const taken = new Set([...existing].map(item => String(item).replace(/\.jsonl$/i, '').toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; n < 1000; n++) {
        const candidate = `${base} (${n})`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${base} ${Date.now()}`;
}
