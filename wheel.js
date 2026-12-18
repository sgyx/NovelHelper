// 插件弹窗里的滚轮：鼠标停在没点进去的长文本上时，滚的是外面一层（整个弹窗），不是框里的内容。
//
// 浏览器默认先滚鼠标下面那个能滚的元素。弹窗里能自己滚的长文本很多：生成的条目、定案资料、整份大纲（文本框），
// 「和改之前对比」、定稿和收卷的改动对比、提示词预览（灰底的 pre）。拼出来的全书总纲一个框就有几万像素高，
// 鼠标落在它上面往下滚，滚的全是框里的字，弹窗纹丝不动，作者以为弹窗卡死了。
// 点进去以后（文本框获得焦点，或者在这块文本上按过鼠标）滚轮照常滚它自己；它自己的滚动条也照样能拖。
// 外面一层已经滚到头、再往那个方向滚不动时不拦，让里面照常滚，不然到了底部想看最后一个框的后半段就没办法了。
// 勾选章节、条目这种短列表不管：列表本来就不长，鼠标停在上面滚列表是作者想要的。

const LINE = 16;
const LONG_TEXT = 'textarea, pre';
let engaged = null;

function deltaPixels(event, scroller) {
    if (event.deltaMode === 1) return event.deltaY * LINE;
    if (event.deltaMode === 2) return event.deltaY * scroller.clientHeight;
    return event.deltaY;
}

function canScroll(node, delta) {
    if (delta > 0) return node.scrollTop + node.clientHeight < node.scrollHeight - 1;
    if (delta < 0) return node.scrollTop > 0;
    return false;
}

/** 往外找第一个能往这个方向滚的元素（弹窗正文、总览的分页等） */
function outerScroller(from, delta) {
    for (let node = from.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1 && canScroll(node, delta)) return node;
    }
    return null;
}

const PLUGIN = '[class*="novel-workflow"], #novel-writing-workflow';

function pluginText(target) {
    const box = target instanceof Element ? target.closest(LONG_TEXT) : null;
    return box && box.closest(PLUGIN) ? box : null;
}

function onWheel(event) {
    if (event.ctrlKey || !event.deltaY) return;
    const box = pluginText(event.target);
    if (!box || box === box.ownerDocument.activeElement || box === engaged) return;
    // 框里本来就滚不动（内容不长）：浏览器自己会滚外面，不用管
    if (box.scrollHeight <= box.clientHeight + 1) return;
    const scroller = outerScroller(box, deltaPixels(event, box));
    if (!scroller) return;
    event.preventDefault();
    scroller.scrollTop += deltaPixels(event, scroller);
}

// 已经挂上滚轮监听的元素。元素被酒馆删掉（弹窗关了）时监听跟着没了，不用自己摘
const watched = new WeakSet();

/** body 下新加的一块（酒馆的弹窗 dialog.popup、插件挂在 body 上的浮层）里有插件的东西，就在它上面挂滚轮监听 */
function watch(node) {
    if (!(node instanceof Element) || watched.has(node)) return;
    if (!node.matches(PLUGIN) && !node.querySelector(PLUGIN)) return;
    watched.add(node);
    node.addEventListener('wheel', onWheel, { passive: false, capture: true });
}

/**
 * 滚轮监听只挂在插件的弹窗上，不挂在整个页面上：非被动的滚轮监听挂在 document 上，
 * 页面任何地方滚一下浏览器都要先等脚本跑完才能滚（聊天区、酒馆自己的设置页都受连累），主线程忙的时候就是卡顿。
 * 插件的长文本框（textarea、pre）都在弹窗里：酒馆的 Popup 在 show() 时把 dialog 直接加到 body 下，
 * 内容在构造时就放进去了，所以只看 body 的直接子元素（不看整棵树，开销可以忽略）。
 * 面板和输入框上方的快捷按钮里没有长文本框，用不着。
 */
export function installWheelPassThrough(doc = document) {
    if (doc.__novelWorkflowWheel) return;
    doc.__novelWorkflowWheel = true;
    // 在哪块长文本上按过鼠标，就算「点进去了」；按到别处就不算了。按鼠标的监听不影响滚动，留在整个页面上
    doc.addEventListener('pointerdown', event => {
        engaged = pluginText(event.target);
    }, { capture: true, passive: true });
    const start = () => {
        for (const node of doc.body.children) watch(node);
        new MutationObserver(records => {
            for (const record of records) for (const node of record.addedNodes) watch(node);
        }).observe(doc.body, { childList: true });
    };
    if (doc.body) start();
    else doc.addEventListener('DOMContentLoaded', start, { once: true });
}
