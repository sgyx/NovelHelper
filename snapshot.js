// 世界书快照的读写。快照存成单独的世界书（「〔快照〕书名·第2卷末」），放在酒馆服务器上：
// 换设备、清浏览器缓存都还在，也能用酒馆自带的世界书界面查看和导出。
import { deleteWorldInfo, updateWorldInfoList, worldInfoCache, worldNames } from './st-api.js';
import { readBook, worldRequest } from './world-state.js';
import { snapshotInfo, snapshotName, volumeEndLabel, withSnapshotInfo } from './history.js';

/** 写一整本世界书并刷新酒馆的界面和缓存。界面刷新失败不影响已经保存的内容。 */
export async function saveBookData(context, name, data) {
    await worldRequest(context, 'edit', { name, data });
    worldInfoCache.set(name, data);
    try {
        context.reloadWorldInfoEditor(name);
        await context.eventSource.emit(context.eventTypes.WORLDINFO_UPDATED, name, data);
    } catch (error) {
        console.warn('[novel-writing-workflow] 世界书已保存，界面刷新失败。', error);
    }
}

/**
 * 服务器上全部世界书的名字（权威名单）。代价很大：酒馆 1.15 起 /api/worldinfo/list 会把每一本世界书整份读出来解析一遍，
 * 只为返回名字（作者的云酒馆 120 本、50MB，开卷时调它是整机卡死的原因之一，见 doc/conventions/performance_review.md）。
 * 所以只留给「要列举全部快照、判断要不要覆盖或删除」的手动操作（重写、清理快照、规划后续卷、整本备份）；
 * 只是查某一份快照在不在，用 readSnapshot 直接读那一本；只是给下拉框列名字，用下面的 shownBookNames。
 */
export async function bookNames(context) {
    const list = await worldRequest(context, 'list', {});
    return list.map(item => item.file_id);
}

/** 列给作者挑的世界书名字（下拉框、给新快照起不重名的名字）：用页面知道的名单，不发请求；取不到再问服务器 */
export async function shownBookNames(context) {
    return worldNames() ?? bookNames(context);
}

/**
 * 新建一本世界书（工作副本、快照）。新书要刷新列表，否则酒馆的世界书下拉里看不到它。
 * 覆盖页面已经知道的同名书（重新收卷的卷末快照、标作废）时不刷新：刷新列表走 /api/settings/get，
 * 酒馆要读 settings.json 加全部预设和主题目录，覆盖同名书时列表本来就没变。
 */
export async function writeNewBook(context, name, data) {
    await worldRequest(context, 'edit', { name, data });
    worldInfoCache.set(name, data);
    if (worldNames()?.includes(name)) return;
    try {
        await updateWorldInfoList();
    } catch (error) {
        console.warn('[novel-writing-workflow] 世界书列表刷新失败。', error);
    }
}

/** 存快照。data 不传就读当前的主书。同名快照直接覆盖（同一卷重新收卷，以最后一次为准）。 */
export async function saveSnapshot(context, book, label, meta, data = null) {
    const source = data ?? await readBook(context, book);
    const name = snapshotName(book, label);
    await writeNewBook(context, name, withSnapshotInfo(source, { ...meta, book, label, at: new Date().toISOString() }));
    return name;
}

/**
 * 读一份快照；不存在返回 null。
 * names 是调用方已经从服务器列好的名单（循环里查很多份时省得每份都发请求）；不传就直接读这一本：
 * 酒馆对不存在的名字返回空书，而快照至少有一条〔快照信息〕，读到空书就是不存在。
 * 以前不传时先列全部世界书再查，开卷时为了这一份快照把服务器上所有世界书都读了一遍。
 */
export async function readSnapshot(context, name, names = null) {
    if (names && !names.includes(name)) return null;
    const data = await worldRequest(context, 'get', { name });
    if (!data?.entries || !Object.keys(data.entries).length) return null;
    return { name, data, meta: snapshotInfo(data) ?? {} };
}

/** 第 k 卷末（k = 0 是开书时）的快照。被重写合并作废的（stale）不算。 */
export async function findVolumeEnd(context, book, volume, names = null) {
    const found = await readSnapshot(context, snapshotName(book, volumeEndLabel(volume)), names);
    return found && !found.meta.stale ? found : null;
}

/**
 * 改了结局的重写合并之后，更后面各卷的卷末快照都建立在旧剧情上，标成作废。
 * 不删：作者可能还想翻旧版本；只是以后重写时不再拿它们当起点或目标。
 */
export async function markLaterStale(context, book, fromVolume) {
    const names = await bookNames(context);
    const prefix = snapshotName(book, '第');
    let count = 0;
    for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith('卷末')) continue;
        const number = Number(name.slice(prefix.length, -2));
        if (!Number.isInteger(number) || number < fromVolume) continue;
        const found = await readSnapshot(context, name, names);
        if (!found || found.meta.stale) continue;
        await writeNewBook(context, name, withSnapshotInfo(found.data, { ...found.meta, stale: true }));
        count++;
    }
    return count;
}

export async function deleteBook(context, name) {
    const ok = await deleteWorldInfo(name);
    if (!ok) throw new Error(`没能删除世界书「${name}」，可以在酒馆的世界书界面里手动删除。`);
}
