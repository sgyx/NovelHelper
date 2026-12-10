import test from 'node:test';
import assert from 'node:assert/strict';
import { chimeWav, notificationSupport } from '../notify.js';

test('chimeWav：合法的 16 位单声道 WAV，长度和头里写的一致，首尾是渐入渐出（不爆音）', () => {
    const buffer = chimeWav(true, 8000);
    const view = new DataView(buffer);
    const ascii = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length));
    assert.equal(ascii(0, 4), 'RIFF');
    assert.equal(ascii(8, 4), 'WAVE');
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(view.getUint32(40, true), buffer.byteLength - 44);
    assert.equal(view.getInt16(44, true), 0);
    assert.ok(Math.abs(view.getInt16(buffer.byteLength - 2, true)) < 2000);
});

test('chimeWav：跑完和出错停下是两种音', () => {
    assert.notDeepEqual(new Uint8Array(chimeWav(true, 8000)), new Uint8Array(chimeWav(false, 8000)));
});

test('notificationSupport：不支持、http、被拒绝三种情况都说清楚原因', () => {
    assert.equal(notificationSupport({}).ok, false);
    assert.match(notificationSupport({ Notification: { permission: 'default' }, isSecureContext: false }).reason, /http/);
    assert.match(notificationSupport({ Notification: { permission: 'denied' }, isSecureContext: true }).reason, /拒绝/);
    assert.equal(notificationSupport({ Notification: { permission: 'default' }, isSecureContext: true }).ok, true);
});
