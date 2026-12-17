/** Runs against a disposable local Web profile with the packaged plugin installed. See DEVELOPMENT.md. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { chromium } from '../../../apps/web/node_modules/playwright/index.mjs'

const url = new URL(process.env.SI_URL)
assert.equal(url.origin, 'http://127.0.0.1:19678')
const skill = 'table-' + randomUUID().slice(0, 8)
const feedback = '引用行号，标出实测值。'
const original = '示例原回答'
const instructions = 'Report the measured value.'
const h5 = process.env.SI_H5 === '1'
const mirror = 'https://pypi.tuna.tsinghua.edu.cn/simple'
const revised =
  instructions + ' Cite the row number.' + (h5 ? ' Install missing dependencies using ' + mirror : '')
const seen = []
const errors = []
const server = createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  try {
    const { messages, tools, model } = JSON.parse(text)
    const input = JSON.stringify(messages)
    const review = input.includes('Review one skill based')
    const trial = input.includes('Complete the original task')
    const read = input.includes('tool_result')
    const loadSkill = !!tools?.length && !trial && !review && !read
    const actions = ['check_trial_python', 'install_trial_deps', 'export_trial_h5', 'read_trial_file']
    const index = (input.match(/"type":"tool_result"/g) ?? []).length
    const use = loadSkill || (trial && (h5 ? index < actions.length : !read))
    const toolName = loadSkill ? 'skill' : h5 ? actions[index] : 'read_trial_file'
    const toolArgs = loadSkill
      ? { name: skill }
      : toolName === 'read_trial_file'
        ? { file: h5 ? 'meta.json' : 'example.csv' }
        : toolName === 'install_trial_deps'
          ? { timeout: 30, ...(input.includes(mirror) ? { indexUrl: mirror } : {}) }
          : {}
    if (review && tools) {
      assert.deepEqual(tools, [])
      assert.ok(input.includes(feedback) && input.includes(original) && input.includes(instructions))
      assert.ok(input.includes('\\"focus\\":[1]'))
      assert.ok(input.includes(' · V1'))
      seen.push('review')
    }
    // DSH can also generate a title for each Session without passing tools.
    if (trial && tools) {
      assert.deepEqual(tools.map((t) => t.name).sort(), h5 ? [...actions].sort() : ['read_trial_file'])
      assert.ok(!input.includes(original) && !input.includes(feedback))
      if (h5) {
        assert.ok(!input.includes('viewer already ran'))
        if (index === 1) assert.ok(input.includes('Missing Python dependencies'))
        if (index === 2) assert.match(input, /h5py [0-9]+\./)
        if (index === 3) assert.ok(input.includes('meta.json'))
      }
      if (read && !use) {
        if (!h5) assert.ok(input.includes('3,42.5'))
        seen.push(input.includes(revised) ? 'after' : 'before')
      }
    }
    if (tools?.length && !review && !trial && read) {
      assert.ok(input.includes(instructions))
      seen.push('auto')
    }
    const answer = review
      ? JSON.stringify({ notes: '补充行号。', body: revised })
      : trial
        ? input.includes(revised)
          ? '第 3 行，实测值 42.5'
          : '42.5'
        : original
    const send = (value) => res.write('event: ' + value.type + '\ndata: ' + JSON.stringify(value) + '\n\n')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    send({
      type: 'message_start',
      message: {
        id: 'msg_1',
        model,
        role: 'assistant',
        type: 'message',
        content: [],
        usage: { input_tokens: 100, output_tokens: 0 },
      },
    })
    send({
      type: 'content_block_start',
      index: 0,
      content_block: use
        ? { type: 'tool_use', id: 'call_' + index, name: toolName, input: {} }
        : { type: 'text', text: '' },
    })
    send({
      type: 'content_block_delta',
      index: 0,
      delta: use
        ? {
            type: 'input_json_delta',
            partial_json: JSON.stringify(toolArgs),
          }
        : { type: 'text_delta', text: answer },
    })
    send({ type: 'content_block_stop', index: 0 })
    send({
      type: 'message_delta',
      delta: { stop_reason: use ? 'tool_use' : 'end_turn' },
      usage: { input_tokens: 100, output_tokens: 10 },
    })
    send({ type: 'message_stop' })
    res.end()
  } catch (e) {
    errors.push(e)
    res.end()
  }
})
server.listen(19679, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH })
  const page = await browser.newPage({
    viewport: { width: 1340, height: 910 },
    locale: 'zh-CN',
    colorScheme: 'light',
  })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(e))
  const button = (name) => page.getByRole('button', { name, exact: true }).last()
  const open = () => page.getByText('Skill 注册中心', { exact: true }).last().click()
  await page.goto(url.href)
  await button('继续')
    .waitFor({ timeout: 4500 })
    .catch(() => {})
  if (await button('继续').isVisible()) await button('继续').click()
  await open()
  const row = page.locator('.si-section').filter({ hasText: skill })
  const md = Buffer.from(
    '---\nname: ' + skill + '\ndescription: Read measured values from a table\n---\n' + instructions + '\n',
  )
  await page
    .locator('.si-main input[type=file]')
    .last()
    .setInputFiles(
      h5
        ? {
            name: 'fixture.zip',
            mimeType: 'application/zip',
            buffer: Buffer.from(
              zipSync({
                'SKILL.md': md,
                'scripts/h5_view.py': readFileSync('shiyan/skills/h5-view/scripts/h5_view.py'),
              }),
            ),
          }
        : {
            name: 'SKILL.md',
            mimeType: 'text/markdown',
            buffer: md,
          },
    )
  await row.waitFor()
  await button('返回会话').click()
  const composer = page.locator('[data-composer-input][contenteditable=true]').last()
  const choose = page.getByText('选择一个工作区开始', { exact: true }).first()
  await composer.or(choose).first().waitFor()
  if (!(await composer.isVisible())) {
    await button('选择工作区').click()
    await button('编辑路径').click()
    const dir = resolve('tmp/skill-iteration/workspace')
    mkdirSync(dir, { recursive: true })
    await page.getByRole('dialog').locator('input[aria-label="编辑路径"]').fill(dir)
    await page.keyboard.press('Enter')
    await button('打开').click()
  }
  await composer.fill('查一下表格里的实测值')
  await composer.press('Enter')
  await page.locator('.si-action').last().click()
  const panel = page.locator('.si-side')
  await panel.locator('textarea').waitFor()
  assert.equal(await panel.locator('select').inputValue(), skill)
  await panel.getByRole('checkbox', { name: '标记重点 #1', exact: true }).check()
  await panel.getByRole('button', { name: '已标记 1', exact: true }).click()
  await panel.locator('.si-entry summary').first().click()
  assert.ok((await panel.locator('.si-extra').first().innerText()).includes(skill))
  await panel.locator('textarea').fill(feedback)
  await button('开始迭代').click()
  await button('对比试跑').waitFor()
  await panel.getByText('本次标记的重点', { exact: true }).waitFor()
  assert.equal(await button('启用新版').isDisabled(), true)
  await panel
    .locator('input[type=file]')
    .setInputFiles(
      h5
        ? 'shiyan/data/inbox/R003/20261119_154550_907.h5'
        : { name: 'example.csv', mimeType: 'text/csv', buffer: Buffer.from('row,measured\n3,42.5\n') },
    )
  if (h5) {
    const fresh = panel.getByRole('checkbox', { name: /从空环境试跑/ })
    assert.equal(await fresh.isChecked(), false)
    await fresh.check()
  }
  await button('对比试跑').click()
  await panel.getByText('第 3 行，实测值 42.5', { exact: true }).waitFor({ timeout: h5 ? 160000 : 12000 })
  if (h5) {
    const reports = panel.locator('.si-pair .si-box')
    assert.ok((await reports.nth(0).innerText()).includes('https://pypi.org/simple'))
    assert.ok((await reports.nth(1).innerText()).includes(mirror))
  }
  assert.deepEqual(seen, ['auto', 'review', 'before', 'after'])
  const history = panel.locator('.si-sessions')
  const reader = page.locator('.si-reader')
  const buttons = history.locator('button')
  const ids = await buttons.evaluateAll((items) => items.map((item) => item.title))
  assert.equal(ids.length, 4)
  assert.equal(new Set(ids).size, 4)
  const main = page.locator('[data-conversation-session="' + ids[0] + '"]:visible').first()
  await main.waitFor()
  await panel.locator('textarea').fill('保留这条未提交的评价')
  for (const [index, title] of ['B 迭代分析', 'C1 旧版试跑', 'C2 新版试跑'].entries()) {
    const target = history.getByRole('button', { name: title, exact: true })
    await target.click()
    await reader.locator('[data-conversation-session="' + ids[index + 1] + '"]').waitFor()
    await reader
      .getByText(index === 0 ? '补充行号。' : 'read_trial_file', { exact: false })
      .first()
      .waitFor()
    assert.equal(await main.isVisible(), true)
    assert.equal(await page.locator('[data-row-key^="session:si-"]').count(), 0)
    await reader.getByRole('button', { name: '对话', exact: true }).click()
    await reader
      .getByText(['补充行号。', '42.5', '第 3 行，实测值 42.5'][index], { exact: false })
      .first()
      .waitFor()
    await reader.getByRole('button', { name: '返回迭代记录' }).click()
    assert.equal(await panel.locator('textarea').inputValue(), '保留这条未提交的评价')
  }
  if (h5) console.log('Two distinct clean Python environments completed check, install, export and read.')
  page.on('dialog', (dialog) => dialog.accept())
  await button('启用新版').click()
  await panel.locator('summary').filter({ hasText: '当前版本' }).first().waitFor()
  await open()
  await row.locator('.si-tag').filter({ hasText: /^V2$/ }).waitFor()
  const manual = row.getByRole('switch', { name: '仅手动调用', exact: true })
  await manual.click()
  await row.locator('input[role=switch]:checked').nth(2).waitFor()
  await manual.click()
  await row.locator('input[role=switch]:not(:checked)').waitFor()
  await row.locator('button[aria-expanded]').click()
  await row.getByRole('button', { name: 'C2 新版试跑' }).click()
  await reader.getByText('read_trial_file', { exact: false }).first().waitFor()
  await reader.getByRole('button', { name: '返回迭代记录' }).click()
  await row.getByRole('button', { name: '恢复此版本' }).click()
  await row.locator('.si-tag').filter({ hasText: /^V1$/ }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Web passed: model-selected skill, review, paired reads, activation, invocation policy, rollback.',
  )
} finally {
  await browser?.close()
  server.close()
}
