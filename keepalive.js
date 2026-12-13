// 自动写作期间的后台保活：循环播放一段无声音频。
//
// 为什么要：手机上切出浏览器、锁屏，或者电脑上标签页长时间在后台时，浏览器会冻结页面、掐断网络连接；
// 酒馆后端发现浏览器的连接断了就会取消发往模型的请求，自动写作写到一半就停了。
// 正在「播放媒体」的页面浏览器不冻结，所以自动写作一开始就放一段无声音频，跑完再停。
//
// 为什么是整个运行期间都放，而不是只在请求时放：自动写作在两次请求之间会等（出错重试等 5～30 秒，
// 限流按报错里的时间等一两分钟）。这段时间没有请求，只在请求时放的话页面照样会在等待中被冻结，
// 计时器停了，醒来时已经过了很久，或者干脆被系统回收。
//
// 细节沿用用户之前做的「后台保活」扩展：
// - 10 秒的 WAV：Chrome 对 5 秒以下的短音频当提示音，不建媒体会话、不出通知，享受不到「在放音乐」的待遇；
// - 采样不是全零，而是恒定的极小直流偏移（16 位的 32，约 -60 dBFS）：Chrome 按实际输出的音量判断页面
//   「有没有在出声」（门槛约 -72 dBFS），全零被判成没出声 —— 电脑上标签页没有喇叭图标，手机上切后台照样断
//   （1.12.5 之前就是这样）。直流没有振动、频率是 0，喇叭放不出、耳朵听不见，但 Chrome 的音量检测照样算数。
//   实测 16（约 -66）算出声、4（约 -78）不算，取 32 留余量；
// - 不能调低 volume：音量是在 Chrome 检测之前乘上去的，调低就被判成没出声；
// - 用 <audio> 不用 Web Audio：安卓 Chrome 的媒体通知和音频焦点只跟 <audio>/<video> 走；
// - 不能设 muted：静音的媒体不拿音频焦点、不出通知，等于没放。

/** 听不见的 WAV 的字节（纯逻辑，方便测试）。seconds 秒、rate 采样率、16 位单声道，每个采样都是 DC_LEVEL */
export const DC_LEVEL = 32;

export function silentWav(seconds = 10, rate = 8000) {
    const n = seconds * rate;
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
    // 逐个按小端写（WAV 规定小端），不依赖本机字节序
    for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, DC_LEVEL, true);
    return buffer;
}

const TITLE = '小说写作助手：自动写作中';
let audio = null;
let wanted = false;
let problem = '';
const listeners = new Set();
const changed = () => listeners.forEach(listener => listener());

function element() {
    if (audio) return audio;
    audio = new Audio(URL.createObjectURL(new Blob([silentWav()], { type: 'audio/wav' })));
    audio.loop = true;
    // 我们没让停它却停了：被别的 app 抢了音频焦点，或者在通知栏点了暂停。切回页面时再接着放
    audio.addEventListener('pause', () => {
        if (!wanted) return;
        problem = '音频被暂停了（多半是别的 app 在放声音，或者在通知栏点了暂停），切回这个页面时会自动接着放';
        changed();
    });
    audio.addEventListener('playing', () => {
        problem = '';
        changed();
    });
    return audio;
}

function play() {
    const media = element();
    if ('mediaSession' in navigator) {
        try {
            navigator.mediaSession.metadata = new MediaMetadata({ title: TITLE, artist: '后台保活（无声）' });
        } catch {
            // 老浏览器没有 MediaMetadata，不影响播放
        }
    }
    media.play().then(() => {
        problem = '';
        changed();
    }).catch(error => {
        // 页面还没被点过时浏览器不让播放；自动写作是点「开始」启动的，一般不会碰到
        problem = error?.name === 'NotAllowedError' ? '浏览器暂不允许播放，点一下页面后会自动开始' : `没能开始播放：${error?.message || error}`;
        changed();
    });
}

/** 开始保活。要在点击「开始」的那一刻同步调用（浏览器只允许用户操作触发的播放） */
export function startKeepAlive() {
    if (typeof Audio === 'undefined') return;
    wanted = true;
    if (audio && !audio.paused) return;
    play();
}

export function stopKeepAlive() {
    wanted = false;
    problem = '';
    if (audio) {
        audio.pause();
        audio.currentTime = 0;
    }
    // 只清自己设的：用户如果还装着别的保活扩展，它可能正在用媒体会话
    if ('mediaSession' in navigator && navigator.mediaSession.metadata?.title === TITLE) {
        navigator.mediaSession.metadata = null;
    }
    changed();
}

export function keepAliveState() {
    return { on: wanted, playing: Boolean(wanted && audio && !audio.paused), problem };
}

export function onKeepAliveChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

if (typeof document !== 'undefined') {
    // 切回页面、或者点了一下页面：之前被暂停或者不让播的，接着放
    const resume = () => {
        if (wanted && audio?.paused) play();
    };
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) resume();
    });
    document.addEventListener('pointerdown', resume, true);
}
