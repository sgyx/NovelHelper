// 合并入口（1.31.0）点开后的几个选项：开新书、从别人的小说开始、回退 / 重写、备份与导出。
// 纯数据和判断，不碰酒馆接口；弹窗在 choice-dialog.js，点了之后做什么在 index.js 的 CHOICE_ACTIONS。
//
// 为什么合并：没绑书的对话里原来摆着二十多个按钮，第一次用的人分不清「新建小说世界书」「导入已有大纲」「轻量开书」
// 该点哪个，而且大半按钮要有书才用得上。现在面板上只问一件事，点开再按「你手上有什么、想做什么」选。
//
// 每个选项两个名字：title 用没接触过插件的人也看得懂的话说处境；name 是功能名，手册、报错、弹窗标题里用的都是它，
// 两个一起显示，照着手册找的人和第一次用的人都认得出来。
// disabled：现在点了一定会被拒的，写明原因灰掉，不藏起来 —— 藏了的话，照手册来找的人会以为功能没了。

/** 面板「开新书」。talked：这个对话里作者已经发过消息（多半聊过了，直接建书是下一步） */
export function startChoices({ talked = false } = {}) {
    const talk = {
        id: 'talk',
        icon: 'fa-comments',
        title: talked ? '还没聊清楚，想接着聊' : '只有个想法，还没聊过',
        name: '先和 AI 聊',
        desc: '在输入框里填好一条提示词，你补上想写什么再发送，和 AI 一步步聊出人物和剧情。聊定了再建书',
        badge: talked ? '' : '第一次用选这个',
    };
    const build = {
        id: 'newBook',
        icon: 'fa-book-medical',
        title: '已经在这个对话里聊好了',
        name: '新建小说世界书',
        desc: talked
            ? '把上面聊定的内容整理成这本书的资料（人物、设定、分卷大纲），你核对后建书，接着开第一卷'
            : '这个对话里还没聊过。在别处聊好了的，也可以点这里直接粘贴定下来的内容',
        badge: talked ? '接着上面聊的往下走' : '',
    };
    return [
        ...(talked ? [build, talk] : [talk, build]),
        {
            id: 'importDraft',
            icon: 'fa-file-lines',
            title: '大纲已经写好了',
            name: '导入已有大纲',
            desc: '选文件或粘贴。可以先在对话里改几处再建书；没改的地方照用原文，不会被重写或压缩',
        },
        {
            id: 'fromWorldbook',
            icon: 'fa-book-atlas',
            title: '有一本现成的世界书',
            name: '用现成世界书开书',
            desc: '比如别人写的角色扮演世界书。先检查一遍、停掉写小说用不上的条目，再复制成新书，原来那本不动',
        },
        {
            id: 'lightBook',
            icon: 'fa-bolt',
            title: '不想列大纲，马上开写',
            name: '轻量开书',
            desc: '只为某个爽点、某类场面写：填上人设和想看的就能开写，写几章排几章。以后想认真写长，可以再升级',
        },
    ];
}

/** 面板「从别人的小说开始」 */
export function sourceChoices() {
    return [
        {
            id: 'continueBook',
            icon: 'fa-file-import',
            title: '接着它往下写',
            name: '续写已有小说',
            desc: '导入原作 txt，整理出人物、设定和前情，从结尾（或中间某一章）接着写',
        },
        {
            id: 'adaptBook',
            icon: 'fa-pen-nib',
            title: '改成另一个故事',
            name: '改写原作',
            desc: '改结局、改感情线、换走向：先在对话里和 AI 定怎么改，再按改后的大纲一卷一卷重新写',
        },
        {
            id: 'borrowBook',
            icon: 'fa-globe',
            title: '只借它的世界，写全新的故事',
            name: '只借设定开新书',
            desc: '只取世界观、规则、势力这些设定，人物和剧情自己重新定',
        },
        {
            id: 'spiceBook',
            icon: 'fa-pepper-hot',
            title: '原文不动，只在几处加内容',
            name: '原作加料',
            desc: '比如把一笔带过的场面写出来。不建书，直接导出加好的 txt',
        },
    ];
}

/** 面板「回退 / 重写」。volume 是 readVolume 的结果；禁用的条件和 rollback.js 打开时的检查是同一套 */
export function redoChoices(volume = {}) {
    const rewriting = Boolean(volume.rewrite && !volume.rewrite.merged && !volume.rewrite.abandoned);
    let blocked = '';
    if (volume.role === 'discussion') blocked = '这是讨论对话，没有正文。到写那一卷的对话里点';
    else if (volume.rolledBack) blocked = '这个对话已经回退过，到回退后的分支对话里点';
    else if (volume.closed) blocked = '这一卷已经收卷，用下面的「重写本卷」';
    else if ((volume.archivedThrough ?? 0) <= (volume.startedThrough ?? 0)) blocked = '这一卷还没有定稿的章节，不用回退：直接改正文或重新生成就行';
    return [
        {
            id: 'rollback',
            icon: 'fa-rotate-left',
            title: '这一卷正写着，从某一章起重来',
            name: '回退到第 N 章',
            desc: '剧情状态、人物条目、进度都退回到那一章之前，在新对话里接着写。动手前自动存一份备份',
            disabled: blocked,
        },
        rewriting
            ? {
                id: 'rewrite',
                icon: 'fa-code-merge',
                title: '结束这次重写：合并或放弃',
                name: '重写本卷',
                desc: '这个对话正在重写某一卷：写完收卷后在这里合并回原书，不想要了也在这里放弃',
            }
            : {
                id: 'rewrite',
                icon: 'fa-pen-ruler',
                title: '已经收卷的某一卷，整卷重写',
                name: '重写本卷',
                desc: '点开选第几卷。在一份副本上写，写完满意了再合并，合并之前原书不动；可以保留原来的结局，也可以改',
            },
    ];
}

/** 面板底部「备份与导出」。bound：当前对话有作品世界书；discussion：讨论对话（没有正文） */
export function keepChoices({ bound = false, light = false, discussion = false } = {}) {
    const noBook = '这个对话还没有书，到这本书的对话里点';
    return [
        {
            id: 'exportVolume',
            icon: 'fa-file-export',
            title: '把写好的正文存成 txt',
            name: light ? '导出本段 txt' : '导出本卷 txt',
            desc: '这个对话里写的各章按章号排好，每章取最后一版',
            disabled: !bound ? noBook : discussion ? '这是讨论对话，没有正文。到写那一卷的对话里点' : '',
        },
        {
            id: 'backup',
            icon: 'fa-box-archive',
            title: '备份整本书，或从备份恢复',
            name: '备份与恢复',
            desc: '世界书、全部讨论和各卷对话打包成一个文件。换电脑、误删时用它找回来',
        },
        {
            id: 'cleanSnapshots',
            icon: 'fa-broom',
            title: '删掉用不着的自动备份',
            name: '清理快照',
            desc: '收卷、回退、重写前插件会自动存一份世界书备份（快照），写久了会攒很多，在这里一次清掉',
            disabled: bound ? '' : noBook,
        },
    ];
}
