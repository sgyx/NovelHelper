// 字数自动校准：写正文时告诉写作模型的字数，按它上一章实际写了多少自动打折扣。
//
// 为什么要：模型数不清自己写了多少字，而且偏差很稳定 —— 同一个模型、同一本书，章节卡写「约3500字」，
// 章章都写到 5000 左右。上下限、「不要超过」在指令里写了三遍也压不住（见 wordcount.js 的 lengthRule）。
// 但它对数字本身有反应：告诉它小一点的数，它就写短一点。所以插件只改「告诉写作模型的数」，
// 章节卡上、审稿、面板、定稿比对的仍然是作者定的真实目标。
//
// 规则是作者定的（1.13.0）：
// - 超出目标四成以内（目标 3000、写到 4200 以内）不动：多写一些作者能接受，来回调反而不稳；
// - 超过四成：按超出的幅度往下调，瞄准目标的 1.2 倍（4200 和 3000 的中间），留余量不容易调过头写短；
// - 写得比目标短、又正打着折扣：折扣全部撤掉回到 100%，这一章按原字数重写（自动写本卷直接重写，
//   手动写时面板给「重写本章」按钮）。回到 100% 之后如果又超四成，下一章再重新往下调。
// 只看最近一章，不取多章平均：作者要的是「这章超了就调、短了就还原」，看得懂、可预期。
//
// 调多少不按比例算：模型的反应远不成比例。用户实测同一本书：告诉它 3500 实写 5000，
// 告诉它 2100（打六折）实写 4000 —— 数字少了四成，实写只少了两成。这里按「实写 ∝ 提示字数的 ELASTICITY 次方」估算，
// 用户这两组数据算出来是 0.44，取 0.5。

/** 实写字数对提示字数的弹性：提示减半，实写约少三成（√0.5 ≈ 0.71） */
export const ELASTICITY = 0.5;
// 折扣的范围：压得太狠重场会写成梗概；只往下打折扣，写短了的处理是还原和重写，不往上加码
export const FACTOR_MIN = 0.5;
export const FACTOR_MAX = 1;
/** 超出目标多少以内不调（作者定的：3000 写到 4200 以内） */
export const ACCEPT_OVER = 0.4;
/** 要调时瞄准目标的几倍 */
export const AIM = 1.2;
/** 记几章给作者看（判断只看最近一章） */
export const SAMPLE_LIMIT = 5;
// 一章实写不到目标的三成、或超过三倍，多半是章节卡的字数认错了或者这章被手动大改过，不拿来估
const RATIO_MIN = 0.3;
const RATIO_MAX = 3;

const round100 = value => Math.round(value / 100) * 100;
const round50 = value => Math.round(value / 50) * 50;
const roundFactor = value => Math.round(value * 20) / 20;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const positive = value => Number.isFinite(value) && value > 0;

/** 卷数据里的校准记录。老卷没有这一项：默认开着自动校准、不打折扣，等写完第一章再按实际调 */
export function readCalibration(volume) {
    const saved = volume?.lengthCalibration;
    const samples = Array.isArray(saved?.samples) ? saved.samples.filter(item => Number.isInteger(item?.chapter)
        && positive(item.target) && positive(item.actual) && positive(item.factor)) : [];
    return {
        auto: saved?.auto !== false,
        factor: positive(saved?.factor) ? clamp(saved.factor, FACTOR_MIN, FACTOR_MAX) : 1,
        samples: samples.slice(-SAMPLE_LIMIT),
    };
}

/** 告诉写作模型的全章字数 */
export function toldWords(words, factor) {
    if (!positive(words)) return words;
    if (!positive(factor) || factor === 1) return words;
    return Math.max(100, round100(words * factor));
}

/**
 * 重场里各段标的字数一起按比例改。只改总数不改这些的话，各重场加起来还是原来的数，
 * 两个数打架时模型多半跟着更具体的重场字数走（用户手动试的时候就是两样一起改的）。
 * 只认阿拉伯数字（可带千 / k / 万 / w）后面跟「字」的；汉字写的数字不动。
 */
export function scaleScene(scene, factor) {
    const text = String(scene ?? '');
    if (!positive(factor) || factor === 1) return text;
    const units = { 千: 1000, k: 1000, K: 1000, 万: 10000, w: 10000, W: 10000 };
    return text.replace(/(\d+(?:\.\d+)?)(\s*)(千|k|K|万|w|W)?(\s*)字/g, (match, number, gap, unit, space) => {
        const value = Number(number) * (unit ? units[unit] : 1);
        // 太小的不是篇幅（「3字诀」），太大的多半是全书字数
        if (!(value >= 50 && value <= 50000)) return match;
        // 带单位的换成阿拉伯数字整数写（1.2千 → 700），原来的空格照留
        return `${Math.max(50, round50(value * factor))}${unit ? '' : gap}${space}字`;
    });
}

/** 写正文时注入的那张卡：字数和重场字数换成提示用的；没有目标字数或不打折扣时原样返回 */
export function writerCard(card, words, factor) {
    if (!card || !positive(words) || !positive(factor) || factor === 1) return card;
    return { ...card, words: toldWords(words, factor), scene: scaleScene(card.scene, factor) };
}

/**
 * 按刚写完的一章定下一章的折扣。sample.factor 是写这一章时用的折扣：要调时从它算，而不是从现在的折扣算 ——
 * 攒几章一起定稿时，这几章都是同一个折扣写的。
 */
export function nextFactor(sample, current = 1) {
    if (!sample) return current;
    const ratio = sample.actual / sample.target;
    if (!(ratio >= RATIO_MIN && ratio <= RATIO_MAX)) return current;
    if (ratio < 1) return 1;
    if (ratio <= 1 + ACCEPT_OVER) return current;
    return clamp(roundFactor(sample.factor * (AIM / ratio) ** (1 / ELASTICITY)), FACTOR_MIN, FACTOR_MAX);
}

/**
 * 这一章写短了、又正打着折扣：要撤掉折扣按原字数重写（作者定的规则）。
 * 关了自动调整时不算：那是作者手动定的比例，写短了用扩写补，不替作者改比例。
 */
export function needsRewrite(calibration, count, words) {
    return calibration.auto && positive(words) && Number.isFinite(count) && count < words && calibration.factor < 1;
}

/**
 * 记下几章的实写字数。items：[{ chapter, target, actual }]，target 是章节卡上的真实目标。
 * 已经记过的章不再记：攒几章一起定稿时，写完那一刻记过一次，到定稿时折扣可能已经变了，
 * 再记就会把这一章算成「用新折扣写的」。回退后要重写的章由 pruneSamples 先删掉。
 * 一次记好几章时按章号最大的那章定折扣（同一批都是同一个折扣写的）。
 */
export function recordSamples(calibration, items) {
    const known = new Set(calibration.samples.map(item => item.chapter));
    const added = items
        .filter(item => Number.isInteger(item.chapter) && positive(item.target) && positive(item.actual) && !known.has(item.chapter))
        .map(item => ({ chapter: item.chapter, target: item.target, actual: item.actual, factor: calibration.factor }));
    if (!added.length) return calibration;
    const samples = [...calibration.samples, ...added].slice(-SAMPLE_LIMIT);
    const latest = added.reduce((a, b) => (b.chapter > a.chapter ? b : a));
    return { ...calibration, samples, factor: calibration.auto ? nextFactor(latest, calibration.factor) : calibration.factor };
}

/** 回退 / 重写：第 from 章及以后要重写，旧样本作废（不然重写的那几章因为「记过了」不再记） */
export function pruneSamples(calibration, from) {
    return { ...calibration, samples: calibration.samples.filter(item => item.chapter < from) };
}

/** 弹窗和面板上给作者看的一行 */
export function describeCalibration(calibration) {
    const percent = Math.round(calibration.factor * 100);
    const head = calibration.factor === 1 ? '写正文时按章节卡上的字数提示' : `写正文时按章节卡字数的 ${percent}% 提示`;
    const recent = calibration.samples.slice(-3)
        .map(item => `第${item.chapter}章 目标${item.target} 实写${item.actual}（按${Math.round(item.factor * 100)}%提示）`);
    const rule = '，每章定稿后自动调整（超出目标四成以内不动，超过了按幅度调低，写得比目标短就还原到 100% 并重写这一章）';
    return `${head}${calibration.auto ? rule : '（自动调整已关）'}${recent.length ? `。最近：${recent.join('；')}` : ''}`;
}
