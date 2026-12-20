// json-repair.js：从模型回复里取 JSON 的容错
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { jsonFailure, readJson, readPartialJson, repairJson } from '../json-repair.js';

describe('readJson', () => {
    test('前后多说的话、代码块围栏都跳过', () => {
        assert.deepEqual(readJson('好的，结果如下：\n```json\n{"a":1}\n```\n希望有帮助'), { a: 1 });
        assert.deepEqual(readJson('结果：{"a":{"b":[1,2]}} 完'), { a: { b: [1, 2] } });
    });

    test('JSON 后面跟着带花括号的状态栏：取第一个完整对象', () => {
        assert.deepEqual(readJson('{"updates":[]}\n<状态栏>{时间:夜}</状态栏>'), { updates: [] });
    });

    test('JSON 前面的说明里有花括号：跳过解析不了的，往后找', () => {
        assert.deepEqual(readJson('格式是 {title} 这样\n{"a":1}'), { a: 1 });
    });

    test('字符串里的花括号、转义引号不打乱配对', () => {
        assert.deepEqual(readJson('{"t":"他说\\"}\\"了{","n":1} 尾巴}'), { t: '他说"}"了{', n: 1 });
    });

    test('字符串里的原样换行和制表符', () => {
        assert.deepEqual(readJson('{"outline":"第一行\n第二行\t缩进"}'), { outline: '第一行\n第二行\t缩进' });
    });

    test('尾逗号', () => {
        assert.deepEqual(readJson('{"a":[1,2,],"b":{"c":1,},}'), { a: [1, 2], b: { c: 1 } });
    });

    test('字符串里的逗号和右括号不被当成尾逗号删掉', () => {
        assert.deepEqual(readJson('{"a":"x, }","b":1,}'), { a: 'x, }', b: 1 });
    });

    test('取数组', () => {
        assert.deepEqual(readJson('结果：[{"a":1},]', { open: '[' }), [{ a: 1 }]);
    });

    test('默认只要对象：裸数组、空、没有 JSON 都抛错', () => {
        for (const bad of ['[1,2]', '', null, '没有 JSON', '}{', '{“a”:1}']) {
            assert.throws(() => readJson(bad), /no json/, String(bad));
        }
    });

    test('回复被截断：报截断，不拿里面第一个完整的小对象当结果', () => {
        // 整理进总纲出过的事：outline 的值 {head, volumes, remove} 写完了、后面被截断，以前返回的就是它，于是报「没有总纲」
        const cut = '```json\n{"outline":{"head":"","volumes":[{"volume":5,"content":"第5卷"}],"remove":[]},"created":[{"title":"甲","content":"一个人';
        assert.throws(() => readJson(cut), error => error.truncated === true && /写到一半就停了/.test(error.message));
        assert.throws(() => readJson('{"a":"没写完'), error => error.truncated === true);
        // 截断报错里不能有让自动写本卷、补档误判成「请求太长」的词
        assert.throws(() => readJson(cut), error => !/太长|过长|超时|超出/.test(error.message));
    });

    test('前面说明里没配上的花括号不算截断，照样往后找', () => {
        assert.deepEqual(readJson('格式大概是 {时间:夜 这样\n{"a":1}'), { a: 1 });
    });
});

describe('readPartialJson', () => {
    test('完整的回复原样返回', () => {
        assert.deepEqual(readPartialJson('{"a":1,"b":[2]}'), { value: { a: 1, b: [2] }, truncated: false });
    });

    test('截断的回复取已经写完的顶层字段，写到一半的那个整个不要', () => {
        const cut = '{"outline":{"head":"","volumes":[{"volume":5,"content":"第5卷"}],"remove":[]},"created":[{"title":"甲","content":"一个人';
        assert.deepEqual(readPartialJson(cut), { value: { outline: { head: '', volumes: [{ volume: 5, content: '第5卷' }], remove: [] } }, truncated: true });
        assert.deepEqual(readPartialJson('{"a":"x, y","b":"写到一半').value, { a: 'x, y' });
    });

    test('一个字段都没写完：抛截断的报错', () => {
        assert.throws(() => readPartialJson('{"outline":"写到一半'), error => error.truncated === true);
        assert.throws(() => readPartialJson('没有 JSON'), /no json/);
    });
});

describe('jsonFailure', () => {
    test('截断的报错原样传出，其余换成调用方的提示', () => {
        const truncated = Object.assign(new Error('截断'), { truncated: true });
        assert.equal(jsonFailure(truncated, '换掉'), truncated);
        assert.equal(jsonFailure(new Error('no json'), '换掉').message, '换掉');
    });
});

describe('repairJson', () => {
    test('只改字符串外的尾逗号和字符串内的控制字符', () => {
        assert.equal(repairJson('{"a":"1\n2",}'), '{"a":"1\\n2"}');
        assert.equal(repairJson('{"a":",]"}'), '{"a":",]"}');
    });
});
