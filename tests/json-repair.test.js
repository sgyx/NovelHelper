// json-repair.js：从模型回复里取 JSON 的容错
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readJson, repairJson } from '../json-repair.js';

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

    test('默认只要对象：裸数组、截断、空、没有 JSON 都抛错', () => {
        for (const bad of ['[1,2]', '{"a":"没写完', '', null, '没有 JSON', '}{', '{“a”:1}']) {
            assert.throws(() => readJson(bad), /no json/, String(bad));
        }
    });
});

describe('repairJson', () => {
    test('只改字符串外的尾逗号和字符串内的控制字符', () => {
        assert.equal(repairJson('{"a":"1\n2",}'), '{"a":"1\\n2"}');
        assert.equal(repairJson('{"a":",]"}'), '{"a":",]"}');
    });
});
