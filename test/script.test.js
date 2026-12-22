// resource/script.js の現在の挙動を固定するテスト。
// index.html を jsdom に読み込み、ファイル選択からダウンロードまでを画面操作と同じ流れで確認する。
// CDN のスクリプトは読み込まず、ネットワークには接続しない。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { JSDOM } = require('jsdom')

const root = path.join(__dirname, '..')
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
const scriptJs = fs.readFileSync(path.join(root, 'resource/script.js'), 'utf8')

const setup = async (t, { theme } = {}) => {
  const { window } = new JSDOM(indexHtml, {
    url: 'https://wineak.github.io/counterlink/',
    runScripts: 'outside-only',
  })
  t.after(() => window.close())

  const state = { alerts: [], blob: null, downloadName: null }

  // jsdom に無い API の代替
  // (描画されない要素の innerText は、ブラウザでも textContent と同じ値になる)
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent },
    set(value) { this.textContent = value },
  })
  window.URL.createObjectURL = blob => {
    state.blob = blob
    return 'blob:test'
  }
  window.HTMLAnchorElement.prototype.click = function () { state.downloadName = this.download }
  window.bootstrap = { Tooltip: class {} }
  window.alert = message => state.alerts.push(message)
  window.console.log = () => {}
  window.console.error = () => {}
  if (theme) window.localStorage.setItem('theme', theme)

  window.eval(scriptJs)
  await new Promise(resolve => window.addEventListener('load', resolve))

  const $ = selector => window.document.querySelector(selector)
  const $$ = selector => Array.from(window.document.querySelectorAll(selector))
  return { window, state, $, $$ }
}

const waitFor = async condition => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('timeout')
}

const selectFile = ({ window, $ }, content, name = 'mail.html') => {
  const input = $('#file')
  const file = new window.File([content], name, { type: 'text/html' })
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  input.dispatchEvent(new window.Event('change'))
}

const load = async (page, content, name) => {
  selectFile(page, content, name)
  await waitFor(() => !page.$('#download').disabled)
}

const download = async ({ window, state, $ }) => {
  $('#download').click()
  return new Promise(resolve => {
    const reader = new window.FileReader()
    reader.onload = () => resolve(reader.result)
    reader.readAsText(state.blob)
  })
}

const hrefs = html => Array.from(new JSDOM(html).window.document.querySelectorAll('a'))
  .map(a => a.getAttribute('href'))

test('バージョンを表示する', async t => {
  const { $ } = await setup(t)
  assert.equal($('#version').textContent, '1.4.4')
})

test('保存されたテーマを復元し、選択したテーマを保存する', async t => {
  const { window, $, $$ } = await setup(t, { theme: 'light' })
  const html = window.document.documentElement
  assert.equal(html.dataset.bsTheme, 'light')

  $$('#theme .dropdown-item span')[1].click()
  assert.equal(html.dataset.bsTheme, 'dark')
  assert.equal(window.localStorage.getItem('theme'), 'dark')
  assert.equal($('#theme').previousElementSibling.querySelector('i').className, 'fa-solid fa-moon')
})

test('HTML以外のファイルは読み込まない', async t => {
  const page = await setup(t)
  selectFile(page, '<a href="https://example.com/">a</a>', 'mail.txt')
  assert.deepEqual(page.state.alerts, ['HTMLファイルを選択してください'])
  assert.equal(page.$('#download').disabled, true)
})

test('リンクが無いHTMLは読み込まない', async t => {
  const page = await setup(t)
  selectFile(page, '<p>no link</p>')
  await waitFor(() => page.state.alerts.length)
  assert.deepEqual(page.state.alerts, ['変換が必要なリンクが1つも存在しないHTMLファイルです'])
  assert.equal(page.$('#download').disabled, true)
})

test('リンクごとのタイトルと初期チェック状態を決める', async t => {
  const page = await setup(t)
  await load(page, `
    <a href="https://example.com/a">  テキスト[1]|x  </a>
    <a href="https://example.com/b"><img src="https://example.com/b.png" alt="画像の説明">本文</a>
    <a href="https://example.com/c"><img src="https://example.com/c.png"></a>
    <a href="/relative">相対</a>
    <a>パスなし</a>
    <a href="mailto:test@example.com">メール</a>
    <a href="https://example.com/d"></a>
  `)
  const cards = page.$$('#counterLink .card')
  assert.deepEqual(cards.map(card => card.querySelector('textarea').value), [
    'テキスト［1］｜x', '画像の説明', '【テキストなし】', '相対', 'パスなし', 'メール', '',
  ])
  assert.deepEqual(cards.map(card => card.querySelector('[type="checkbox"]').checked), [
    true, true, true, false, false, false, false,
  ])
  assert.deepEqual(cards.map(card => card.querySelector('[data-bs-title]').dataset.bsTitle), [
    'テキスト［1］｜x', '画像の説明', '【テキストなし】',
    '⚠ 相対パスです', '⚠ パスがありません', '⚠ URLではありません', '⚠ タイトルがありません',
  ])
  assert.deepEqual(cards.map(card => card.classList.contains('opacity-35')), [
    false, false, false, true, true, true, true,
  ])
})

test('入力欄の値を制限し、スコアを一括で変更する', async t => {
  const page = await setup(t)
  await load(page, '<a href="https://example.com/a">a</a><a href="https://example.com/b">b</a>')
  const input = (element, value) => {
    element.value = value
    element.dispatchEvent(new page.window.Event('input'))
    return element.value
  }
  const score = page.$('#counterlink-score-0')
  assert.equal(input(score, '150'), '100')
  assert.equal(input(score, '-150'), '-100')
  assert.equal(input(page.$('#counterLink textarea'), '1行目\n2行目'), '1行目2行目')

  page.$('#scoreValue').value = '5'
  page.$('#scoreSet').click()
  assert.deepEqual(page.$$('#counterLink [type="number"]').map(e => e.value), ['5', '5'])
})

test('チェックしたリンクだけをカウンタ付リンクに変換してダウンロードする', async t => {
  const page = await setup(t)
  await load(page, `<html><body>
    <a href="https://example.com/a?x=1&amp;y=2">A</a>
    <a href="https://example.com/b">B</a>
    <a href="https://secure-link.jp/wf/?c=wf12345&amp;sskc=$dt_code$">フォーム</a>
  </body></html>`, 'news.htm')
  page.$$('#counterLink [type="checkbox"]')[1].click()
  page.$$('#counterLink textarea')[0].value = '新しい[タイトル]'
  page.$('#counterlink-score-0').value = '10'

  const html = await download(page)

  assert.equal(page.state.downloadName, 'news.htm')
  assert.ok(html.startsWith('<!DOCTYPE html>\n<html>'))
  assert.ok(html.includes('href="[[lc:https://example.com/a?x=1&y=2|新しい［タイトル］|10]]"'))
  assert.deepEqual(hrefs(html), [
    '[[lc:https://example.com/a?x=1&y=2|新しい［タイトル］|10]]',
    'https://example.com/b',
    '[[wf:wf12345|フォーム|0]]',
  ])
})

test('ダウンロードを繰り返しても同じ結果になる', async t => {
  const page = await setup(t)
  await load(page, '<a href="https://example.com/a">A</a>')
  const first = await download(page)
  assert.equal(await download(page), first)
})
