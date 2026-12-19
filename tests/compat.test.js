// 古い iPhone でもアプリが起動するように、使えない書き方が js/ に入っていないか確かめる。
// 正規表現の後読み (?<= / (?<! は iOS 16.3 以前で読み込み時に文法エラーになり、アプリ全体が止まる。
// Array.prototype.at・findLast・structuredClone は iOS 15.3 以前にない。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const files = ['js', 'js/screens'].flatMap((dir) =>
  readdirSync(new URL('../' + dir, import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => dir + '/' + f));

test('古い iPhone で使えない書き方がない', () => {
  for (const f of files) {
    const code = readFileSync(new URL('../' + f, import.meta.url), 'utf8')
      .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'); // 説明文の行は除く
    assert.doesNotMatch(code, /\(\?<[=!]/, f + '：正規表現の後読み');
    assert.doesNotMatch(code, /\.at\(-?\d/, f + '：Array.prototype.at');
    assert.doesNotMatch(code, /\.findLast\(|structuredClone\(/, f + '：新しい関数');
  }
});
