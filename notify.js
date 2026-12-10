// 自动写本卷跑完或停下时提醒作者：系统通知 + 提示音 + 震动 + 标签页标题。
//
// 为什么四样都要：自动写作一跑就是几十分钟，作者多半切走了。系统通知最显眼，但限制最多：
// - 只有 https 或 localhost 才能用（浏览器规定）。云酒馆多半是 http://IP:端口，这种地址根本弹不出系统通知；
// - 安卓 Chrome 不支持在网页里直接 new Notification（会抛错），只能走 Service Worker，酒馆没有注册；
// 所以提示音才是兜底：页面开始时点过「开始」，浏览器允许之后的播放；保活打开时页面一直在「放音乐」，切后台也能响。
// 标签页标题是给电脑上开着一堆标签页的情况：切回来之前一直显示「【已停】」。
//
// 提示音用 <audio> 放一段生成的 WAV，不用 Web Audio：和保活一个道理，安卓上 <audio> 才拿得到音频焦点。

/** 提示音的 WAV 字节（纯逻辑，方便测试）：两声短促的「叮」，第二声高一点表示跑完，低一点表示出错停下 */
export function chimeWav(ok = true, rate = 22050) {
    const notes = ok ? [880, 1175] : [880, 587];
    const noteSeconds = 0.18;
    const gapSeconds = 0.06;
    const perNote = Math.round(noteSeconds * rate);
    const gap = Math.round(gapSeconds * rate);
    const n = notes.length * perNote + gap * (notes.length - 1);
    const buffer = new ArrayBuffer(44 + n * 2);
    const view = new DataView(buffer);
    const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    text(0, 'RIFF');
    view.setUint32(4, 36 + n * 2, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, n * 2, true);
    let offset = 44;
    notes.forEach((freq, index) => {
        for (let i = 0; i < perNote; i++) {
            // 起落各留一点渐变，不然开头结尾会有「咔」的爆音
            const envelope = Math.min(1, i / (rate * 0.01), (perNote - i) / (rate * 0.04));
            view.setInt16(offset, Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 0.35 * 32767 * envelope), true);
            offset += 2;
        }
        if (index < notes.length - 1) offset += gap * 2;
    });
    return buffer;
}

/** 当前环境能不能弹系统通知，不能的话为什么（给弹窗里的说明用） */
export function notificationSupport(win = globalThis) {
    if (!('Notification' in win)) return { ok: false, reason: '这个浏览器不支持网页通知，只有提示音' };
    if (!win.isSecureContext) return { ok: false, reason: '酒馆地址是 http 开头的，浏览器不允许这种网页弹系统通知，只有提示音（换成 https 才行）' };
    if (win.Notification.permission === 'denied') return { ok: false, reason: '浏览器里已经拒绝过这个网站的通知，要在浏览器的网站设置里改回「允许」，现在只有提示音' };
    return { ok: true, reason: '' };
}

/**
 * 点「开始」时调：在用户点击的这一下里申请通知权限、准备好提示音。
 * 浏览器只在用户操作时允许弹权限请求；等跑完了再要就没有用户操作了。
 */
export function prepareNotify() {
    try {
        if (notificationSupport().ok && Notification.permission === 'default') void Notification.requestPermission().catch(() => {});
    } catch {
        // 申请不了就算了，还有提示音
    }
}

let titleTimer = null;

function flagTitle(flag) {
    if (titleTimer || !document.hidden) return;
    const original = document.title;
    document.title = `${flag} ${original}`;
    const restore = () => {
        if (document.hidden) return;
        document.title = original;
        document.removeEventListener('visibilitychange', restore);
        titleTimer = null;
    };
    titleTimer = true;
    document.addEventListener('visibilitychange', restore);
}

/** 发出提醒。ok：正常跑完（true）还是出错停下（false）。每一样失败都不影响别的 */
export async function notifyDone({ title, body, ok }) {
    try {
        const audio = new Audio(URL.createObjectURL(new Blob([chimeWav(ok)], { type: 'audio/wav' })));
        audio.addEventListener('ended', () => URL.revokeObjectURL(audio.src), { once: true });
        await audio.play();
    } catch (error) {
        console.warn('[novel-writing-workflow] 提示音没放出来（浏览器不让自动播放）。', error);
    }
    try {
        navigator.vibrate?.(ok ? [150, 80, 150] : [400, 120, 400]);
    } catch {
        // 不支持震动
    }
    flagTitle(ok ? '【已写完】' : '【已停】');
    if (!notificationSupport().ok || Notification.permission !== 'granted') return;
    try {
        // tag 相同的通知会替换上一条，连着跑几次也只留最新的一条
        const notification = new Notification(title, { body, tag: 'novel-writing-workflow-autopilot' });
        notification.onclick = () => {
            window.focus();
            notification.close();
        };
    } catch {
        // 安卓 Chrome 不支持在网页里直接 new Notification，只能走 Service Worker；有就用，没有就只靠提示音
        try {
            const registration = await navigator.serviceWorker?.getRegistration?.();
            await registration?.showNotification(title, { body, tag: 'novel-writing-workflow-autopilot' });
        } catch {
            // 都不行就算了
        }
    }
}
