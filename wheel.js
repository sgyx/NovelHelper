// 插件弹窗里的滚轮：鼠标停在没点进去的文本框上时，滚的是整个弹窗，不是框里的内容。
//
// 浏览器默认先滚鼠标下面那个能滚的元素。弹窗里文本框很多（生成的条目、定案资料、整份大纲），
// 拼出来的全书总纲一个框就有几万像素高：鼠标落在它上面往下滚，滚的全是框里的字，弹窗纹丝不动，
// 作者以为弹窗卡死了。点进框里（获得焦点）以后滚轮照常滚框里的内容；框自己的滚动条也照样能拖。
// 弹窗已经滚到头、再往那个方向滚不动时不拦，让框里照常滚，不然到了底部想看最后一个框的后半段就没办法了。

const LINE = 16;

function deltaPixels(event, scroller) {
    if (event.deltaMode === 1) return event.deltaY * LINE;
    if (event.deltaMode === 2) return event.deltaY * scroller.clientHeight;
    return event.deltaY;
}

function canScroll(scroller, delta) {
    if (delta > 0) return scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
    if (delta < 0) return scroller.scrollTop > 0;
    return false;
}

export function installWheelPassThrough(doc = document) {
    if (doc.__novelWorkflowWheel) return;
    doc.__novelWorkflowWheel = true;
    doc.addEventListener('wheel', event => {
        if (event.ctrlKey || !event.deltaY) return;
        const target = event.target instanceof Element ? event.target : null;
        const box = target?.closest('textarea');
        if (!box || box === doc.activeElement || !box.closest('[class*="novel-workflow"]')) return;
        const scroller = box.closest('.popup-content, .popup-body');
        if (!scroller) return;
        const delta = deltaPixels(event, scroller);
        if (!canScroll(scroller, delta)) return;
        event.preventDefault();
        scroller.scrollTop += delta;
    }, { passive: false, capture: true });
}
