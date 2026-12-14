// 指令里「作者要填的栏目」拆出来分栏填（1.13.4）。
//
// 开卷排纲、重排、排一批这些指令，末尾是几个【栏目】让作者填；整条指令插进输入框后，
// 作者要在一大段说明文字里找到栏目再往下写，手机上尤其难改。这里把指令拆成「说明正文 + 栏目」，
// 弹窗里每栏一个输入框，填完按原格式拼回去，发出去的文字和以前手填的一模一样，模型那边不受影响。
//
// 只认末尾连续的、登记过的栏目：说明正文里也有以【本卷主线或调整】开头的句子（「……是作者最新的决定」），
// 按名字全文找会把说明句当成栏目。所以从末尾往上扫，碰到第一个没登记的【标题】就停，上面全算说明正文。
// 附加要求、本书定位、故事线这些都插在第一个填写栏之前（见 prompt-extras.js 的 withChatExtra），
// 它们的标题没登记，正好把说明正文和栏目隔开。

/**
 * 能拆出来填的栏目。inline：值写在标题同一行（「【卷号】第3卷」，和 outlineBase 预填的写法一致）；
 * info：只读的说明（重写时插在中间的【重写说明】），原样保留，不登记的话往上扫到它就停了，卷号和章数会漏掉；
 * card：值是「章号｜……」这样一行一项的章节卡，每项一个输入框。
 */
export const FILL_SLOTS = {
    '卷号': { inline: true, placeholder: '例：第3卷' },
    '本卷章数': { inline: true, placeholder: '例：20。不填就按总纲里本卷的分量自己定' },
    '重写说明': { info: true },
    '本卷主线或调整': { rows: 5, placeholder: '这一卷要发生什么；想改总纲里本卷的计划就写在这里，以这里为准' },
    '上卷结尾或补充资料': { rows: 4, placeholder: '可选：上一卷最后停在哪、要接住的细节，或别的参考资料' },
    '调整': { rows: 5, placeholder: '从这一章起想怎么改' },
    '本章补充或调整': { rows: 4, placeholder: '可选；和章节卡冲突时以这里为准' },
    '章节卡': { card: true },
    '接下来想看什么': { rows: 4, placeholder: '一两句话就行；不写就从看点清单里挑没写过的' },
};

// 章节卡每项多行的给大一点的框，其余单行
export const CARD_ROWS = { '承接': 2, '必达': 3, '重场': 3 };

const HEADING_RE = /^【([^】\n]+)】(.*)$/;
// 标题后面整段括号是写给作者的提示（「（可选；和章节卡冲突时以这里为准）」），不是已填的值
const HINT_RE = /^（[^（）]*）$/;
const CARD_LINE_RE = /^([^｜\n]{1,6})｜(.*)$/;

/**
 * 指令 → { head, slots: [{ name, hint, value, fields }] }；末尾没有可填栏目返回 null（照旧直接插入）。
 * fields 只有章节卡有：[{ name, value }]，每一行都是「名｜值」才拆，有一行不是就当普通文本框。
 */
export function parseFillForm(text) {
    const lines = String(text ?? '').split('\n');
    const slots = [];
    let body = [];
    let first = lines.length;
    for (let i = lines.length - 1; i >= 0; i--) {
        const match = lines[i].match(HEADING_RE);
        if (!match) {
            body.unshift(lines[i]);
            continue;
        }
        const name = match[1];
        const spec = FILL_SLOTS[name];
        if (!spec) break;
        const rest = match[2].trim();
        const hint = !spec.info && HINT_RE.test(rest) ? rest : '';
        const value = [hint ? '' : rest, ...body].join('\n').trim();
        slots.unshift({ name, hint, value, fields: spec.card ? cardFields(value) : null });
        body = [];
        first = i;
    }
    if (!slots.length) return null;
    return { head: lines.slice(0, first).join('\n').replace(/\s+$/, ''), slots };
}

function cardFields(value) {
    const lines = value.split('\n').filter(line => line.trim());
    if (!lines.length) return null;
    const fields = [];
    for (const line of lines) {
        const match = line.match(CARD_LINE_RE);
        if (!match) return null;
        fields.push({ name: match[1].trim(), value: match[2].trim() });
    }
    return fields;
}

/** 拼回指令：栏目之间空一行，和模板原来的排法一样；空栏只留标题，等于以前「没填就发」 */
export function buildFilled(form) {
    const parts = form.slots.map(slot => {
        const spec = FILL_SLOTS[slot.name] ?? {};
        const value = slot.fields
            ? slot.fields.map(field => `${field.name}｜${String(field.value ?? '').trim()}`).join('\n')
            : String(slot.value ?? '').trim();
        if ((spec.inline || spec.info) && !value.includes('\n')) return `【${slot.name}】${value}`;
        return `【${slot.name}】${slot.hint ?? ''}${value ? `\n${value}` : ''}`;
    });
    return `${form.head}\n\n${parts.join('\n\n')}`;
}

/** 弹窗里能编辑的栏目（只读说明除外），给「上次没插入的内容」按栏目名存取用 */
export function editableValues(form) {
    const values = {};
    for (const slot of form.slots) {
        if (FILL_SLOTS[slot.name]?.info) continue;
        values[slot.name] = slot.fields ? slot.fields.map(field => ({ ...field })) : slot.value;
    }
    return values;
}

/**
 * 把上次取消时填的内容带回来。只认同名、同形状的栏：同一条指令下次再开，栏目一般不变；
 * 章节卡的项对不上（模板改了）就不带，免得值串到别的项上。
 */
export function applyValues(form, values) {
    if (!values) return form;
    return {
        ...form,
        slots: form.slots.map(slot => {
            if (!(slot.name in values) || FILL_SLOTS[slot.name]?.info) return slot;
            const saved = values[slot.name];
            if (slot.fields) {
                if (!Array.isArray(saved) || saved.map(field => field.name).join() !== slot.fields.map(field => field.name).join()) return slot;
                return { ...slot, fields: saved.map(field => ({ ...field })) };
            }
            return typeof saved === 'string' && saved.trim() ? { ...slot, value: saved } : slot;
        }),
    };
}

/** 有没有填过任何东西：全空时取消不用存草稿 */
export function hasInput(values) {
    return Object.values(values ?? {}).some(value => (Array.isArray(value) ? value.some(field => String(field.value ?? '').trim()) : String(value ?? '').trim()));
}
