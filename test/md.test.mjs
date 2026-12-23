// Replies: the file paths in them are found, wherever they are written, and nothing else is taken for one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// app/md.js runs in the phone's page; here its elements are plain objects.
const src = fs.readFileSync(new URL('../app/md.js', import.meta.url), 'utf8')
  .replace("import { h } from '/vendor/preact.mjs';", 'const h = (type, props, ...children) => ({ type, props: { ...props, children: children.length > 1 ? children : children[0] } });');
const { markdown, looksLikePath } = await import(`data:text/javascript,${encodeURIComponent(src)}`);

function paths(text) {
  const got = [];
  markdown(text, { path: (p, o) => { got.push([p, !!o.block]); return { type: 'file', props: { p } }; } });
  return got;
}

test('paths in a sentence, in code and in links can be tapped; a path on its own line is shown by itself', () => {
  assert.deepEqual(paths('I saved it to C:\\Users\\me\\Pictures\\cat.png, have a look.'), [['C:\\Users\\me\\Pictures\\cat.png', false]]);
  assert.deepEqual(paths('Open `src/app.js` and `README.md`.'), [['src/app.js', false], ['README.md', false]]);
  assert.deepEqual(paths('The log is at /var/log/app/out.log.'), [['/var/log/app/out.log', false]]);
  assert.deepEqual(paths('See [the report](D:/work/report.pdf).'), [['D:/work/report.pdf', false]]);
  assert.deepEqual(paths('Here it is:\n\n![a cat](C:/pics/my%20cat.png)'), [['C:/pics/my cat.png', true]]);
  assert.deepEqual(paths('`D:\\Work\\shots\\home screen.png`'), [['D:\\Work\\shots\\home screen.png', true]]);
  assert.deepEqual(paths('D:/out/a.png\nD:/out/b.mp4'), [['D:/out/a.png', true], ['D:/out/b.mp4', true]]);
  assert.deepEqual(paths('Attached on the phone:\n- C:\\Users\\me\\.agent-deck\\uploads\\c1\\IMG_1.jpg'), [['C:\\Users\\me\\.agent-deck\\uploads\\c1\\IMG_1.jpg', true]]);
});

test('web links, versions, code and routes are not taken for files', () => {
  assert.deepEqual(paths('Go to https://example.com/a/b.png and call `foo.bar()`. Version `0.3.12`, and/or `npm test`.'), []);
  assert.deepEqual(paths('Use this and/or/that, or src/app/x.js in a sentence.'), []);
  assert.deepEqual(paths('```\nC:\\in\\a\\code\\block.txt\n```'), []);
  assert.equal(looksLikePath('/api', true), false);
  assert.equal(looksLikePath('src/app.js'), false, 'a relative path only counts inside code');
  assert.equal(looksLikePath('src/app.js', true), true);
  // Without a path handler, everything shows as before.
  const plain = markdown('Saved to `C:/x/y.png`');
  assert.equal(plain[0].props.children[1].type, 'code');
});
