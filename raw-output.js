// 弹窗里「查看模型原始输出」那一栏：调模型、再解析结果的弹窗共用。
// 为什么每个弹窗都要有：解析失败时插件只能报一句「没有总纲」「没有返回可读取的结果」，
// 作者看不到模型到底回了什么，分不清是回复没写完（撞上最大长度）、格式写错了、还是被预设或正则改坏了，只能盲目重试，每次都是一次大请求的钱。
// 原文从 runTask 的 onRaw 拿：没去掉思考过程、没过酒馆正则，和插件解析的版本对照着看才看得出是哪一步吃掉了内容。

/**
 * 返回 { element, place, clear, capture, hint }。
 * place(状态文字的元素)：放到那一行按钮下面（不用改各弹窗的模板）；每次开始调模型前 clear()；
 * runTask 的 onRaw 传 capture('这一步的名字')，一次操作调好几个任务的（收卷）各传各的名字，原文按名字分段显示；
 * 报错时 hint(报错文字) 在有原文时补一句去哪看。
 * 有原文才显示，默认收起：正常情况下作者不用看。
 */
export function rawOutputBox({ summary = '查看模型原始输出（排查用）' } = {}) {
    const element = document.createElement('details');
    element.className = 'novel-workflow-raw-output';
    element.hidden = true;
    element.innerHTML = `<summary>${summary}</summary>
        <p class="novel-workflow-hint">模型返回的原文，没去掉思考过程、没过酒馆正则。结果不对或者报错时拿来对照：末尾断在半句话上 = 撞上了最大长度；格式和要求的不一样 = 模型没照做；原文里有、结果里没有 = 被预设或正则清掉了。</p>
        <textarea class="text_pole" rows="10" readonly></textarea>`;
    const area = element.querySelector('textarea');
    const parts = new Map();
    const render = () => {
        const labelled = parts.size > 1 || [...parts.keys()].some(Boolean);
        area.value = [...parts].map(([label, raw]) => (labelled && label ? `【${label}】\n${raw}` : raw)).join('\n\n');
        element.hidden = !parts.size;
    };
    return {
        element,
        place(anchor) {
            (anchor?.closest?.('.novel-workflow-actions') ?? anchor)?.after(element);
            return this;
        },
        // 请求本身失败（没连上、被拒）时没有原文，不提示
        hint(message) {
            return parts.size ? `${message}（可展开下方「查看模型原始输出」看模型实际回了什么）` : message;
        },
        clear() {
            parts.clear();
            element.open = false;
            render();
        },
        capture(label = '') {
            return raw => {
                parts.set(label, String(raw ?? ''));
                render();
            };
        },
    };
}
