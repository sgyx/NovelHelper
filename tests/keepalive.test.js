import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepAliveState, silentWav, startKeepAlive, stopKeepAlive } from '../keepalive.js';

test('无声 WAV：10 秒、8 位单声道、全是零点 128', () => {
    const buffer = silentWav();
    const view = new DataView(buffer);
    const text = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length));
    assert.equal(text(0, 4), 'RIFF');
    assert.equal(text(8, 4), 'WAVE');
    assert.equal(view.getUint16(22, true), 1, '单声道');
    assert.equal(view.getUint32(24, true), 8000, '采样率');
    assert.equal(view.getUint16(34, true), 8, '8 位');
    assert.equal(view.getUint32(40, true), 80000, '10 秒的采样数');
    assert.equal(buffer.byteLength, 44 + 80000);
    assert.ok(new Uint8Array(buffer, 44).every(value => value === 128), '每个采样都是零点，完全无声');
});

test('没有浏览器音频的环境里开关保活不报错', () => {
    startKeepAlive();
    stopKeepAlive();
    assert.deepEqual(keepAliveState(), { on: false, playing: false, problem: '' });
});
