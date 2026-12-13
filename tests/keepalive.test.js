import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DC_LEVEL, keepAliveState, silentWav, startKeepAlive, stopKeepAlive } from '../keepalive.js';

test('保活 WAV：10 秒、16 位单声道、每个采样都是同一个极小的正数（直流，听不见但 Chrome 认作出声）', () => {
    const buffer = silentWav();
    const view = new DataView(buffer);
    const text = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length));
    assert.equal(text(0, 4), 'RIFF');
    assert.equal(text(8, 4), 'WAVE');
    assert.equal(view.getUint16(22, true), 1, '单声道');
    assert.equal(view.getUint32(24, true), 8000, '采样率');
    assert.equal(view.getUint32(28, true), 16000, '每秒字节数');
    assert.equal(view.getUint16(32, true), 2, '每帧字节数');
    assert.equal(view.getUint16(34, true), 16, '16 位');
    assert.equal(view.getUint32(40, true), 160000, '10 秒的数据字节数');
    assert.equal(view.getUint32(4, true), 36 + 160000);
    assert.equal(buffer.byteLength, 44 + 160000);
    // 全零会被 Chrome 判成没出声（门槛约 -72 dBFS ≈ 8/32768），保活等于没开
    assert.ok(DC_LEVEL >= 16 && DC_LEVEL <= 64, '要高过 Chrome 的出声门槛，又小到可以忽略');
    for (let offset = 44; offset < buffer.byteLength; offset += 2) {
        assert.equal(view.getInt16(offset, true), DC_LEVEL);
    }
});

test('没有浏览器音频的环境里开关保活不报错', () => {
    startKeepAlive();
    stopKeepAlive();
    assert.deepEqual(keepAliveState(), { on: false, playing: false, problem: '' });
});
