import { expect, mock, test } from 'claude-code/testing'

import { BRICK_W, brickLayout, CHIP_H, chipColors, countedAt, countingSvg, countReply, ctxColor, ctxPercent, promptEstimateUsd, replyLabel, tileFontSize } from './register.tsx'

// Tests for this fork's changes: the bar fills from Claude's own task list,
// every subagent shows on the bar and reports its own steps, and an agent's
// model is never changed.

const PLUGIN = 'savvy-progress'
const PROGRESS = 'mcp__savvy-progress__progress'
// Stands for the engine beneath the band: it draws nothing of its own.
const engineBand = (on: Parameters<Parameters<typeof test>[1]>[1]) =>
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return Text({ children: 'engine' })
  })

const band = { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 100, scroll: { offset: 0, bodyRows: 4 }, view: {} }

async function barText($: Parameters<Parameters<typeof test>[1]>[0]): Promise<string | undefined> {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: band })
  const svg = (await ui.findAll({ type: 'Svg' }))[0]
  await ui.unmount()
  return svg ? String(svg.props.source) : undefined
}

test('inline: TodoWrite fills the bar and finishes it', async ($, on) => {
  engineBand(on)
  on('tool.call', () => ({ result: {} }))
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  const todos = (done: number) =>
    ['Read the code', 'Make the change', 'Run the tests'].map((content, i) => ({
      content,
      activeForm: `${content}ing`,
      status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending',
    }))

  expect(await barText($)).toBeUndefined()
  await $.tool.call({ tool: 'TodoWrite', todos: todos(0) } as never)
  expect(await barText($)).toContain('Tasks 0/3')
  await $.tool.call({ tool: 'TodoWrite', todos: todos(2) } as never)
  expect(await barText($)).toContain('Tasks 2/3')
  await $.tool.call({ tool: 'TodoWrite', todos: todos(3) } as never)
  expect(await barText($)).toContain('Done')

  // The finished bar clears at the next prompt.
  await $.prompt.submit({ text: 'next thing' } as never).catch(() => undefined)
  expect(await barText($)).toBeUndefined()
})

test('inline: TaskCreate and TaskUpdate fill the bar', async ($, on) => {
  let n = 0
  on('tool.call', (_$, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: String(++n), subject: String((e as { subject?: string }).subject) } } }
    return { result: { success: true, taskId: String((e as { taskId?: string }).taskId), updatedFields: ['status'] } }
  })
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: 'one' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Two', description: 'two' } as never)
  expect(await barText($)).toContain('Tasks 0/2')
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' } as never)
  expect(await barText($)).toContain('Tasks 1/2')
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'deleted' } as never)
  expect(await barText($)).toContain('Done')
})

test('inline: a subagent task list does not touch the main bar', async ($, on) => {
  engineBand(on)
  on('tool.call', () => ({ result: {} }))
  await $.tool.call({ tool: 'TodoWrite', agentId: 'a1', todos: [{ content: 'x', activeForm: 'x', status: 'pending' }] } as never)
  expect(await barText($)).toBeUndefined()
})

test('the progress tool outranks the task list', async ($, on) => {
  on('tool.call', () => ({ result: {} }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.tool.call({ tool: PROGRESS, title: 'Launch kit', phase: 'delegate', total: 4, done: 1 } as never)
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'x', activeForm: 'x', status: 'completed' }] } as never)
  const bar = await barText($)
  expect(bar).toContain('Launch kit')
  expect(bar).toContain('Tasks 1/4')
})

type T$ = Parameters<Parameters<typeof test>[1]>[0]
type TOn = Parameters<Parameters<typeof test>[1]>[1]

// The engine beneath agent.spawn: each spawn gets the next id; resumes keep theirs.
function agentEngine(on: TOn, seen: { prompt?: string; model?: string }[] = []) {
  mock.clock(on)
  engineBand(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  let n = 0
  on('agent.spawn', (_$, e) => {
    seen.push({ prompt: e.prompt, model: e.model })
    const resumed = (e as { resume?: { agentId: string } }).resume
    return { model: e.model ?? e.parentModel, agentId: resumed?.agentId ?? `a${++n}` }
  })
  return seen
}

const spawn = ($: T$, extra: Record<string, unknown> = {}) =>
  $.agent.spawn({
    tool_use_id: `t${Math.random()}`,
    subagentType: 'general-purpose',
    description: 'Look around',
    prompt: 'look',
    provider: 'engine',
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
    ...extra,
  } as never)

const finish = ($: T$, agentId: string) =>
  ($.turn.complete as (e: unknown) => Promise<unknown>)({ agentId, reason: 'answer', answer: 'ok', usage: null })

async function dismiss($: T$) {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: band })
  await ui.press({ key: 'savvy-dismiss' })
  await ui.unmount()
}

test('agents: an agent shows on the bar until it finishes, background or not', async ($, on) => {
  agentEngine(on)
  await spawn($, { background: true })
  const during = await barText($)
  expect(during).toContain('Agents')
  expect(during).toContain('1 running')
  expect(during).not.toContain('Tasks')
  await finish($, 'a1')
  expect(await barText($)).toContain('Done')
})

test('agents: the count holds through a dismiss and a second agent', async ($, on) => {
  agentEngine(on)
  await spawn($)
  await dismiss($)
  expect(await barText($)).toBeUndefined()
  await spawn($)
  await finish($, 'a1')
  const bar = await barText($)
  expect(bar).toContain('1 running')
  expect(bar).not.toContain('Done')
  await finish($, 'a2')
  expect(await barText($)).toContain('Done')
})

test('agents: an agent still out when a task list finishes keeps counting', async ($, on) => {
  agentEngine(on)
  await spawn($)
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'x', activeForm: 'x', status: 'completed' }] } as never)
  await spawn($)
  await finish($, 'a1')
  expect(await barText($)).toContain('1 running')
})

test('agents: a denied spawn draws no bar', async ($, on) => {
  mock.clock(on)
  engineBand(on)
  on('agent.spawn', () => ({ deny: 'no' }))
  await spawn($).catch(() => undefined)
  expect(await barText($)).toBeUndefined()
})

test('agents: a resume gets no second brief and keeps the row', async ($, on) => {
  const seen = agentEngine(on)
  await spawn($)
  await finish($, 'a1')
  await spawn($, { prompt: 'one more thing', resume: { agentId: 'a1' } })
  expect(seen[1]?.prompt).toBe('one more thing')
  expect(await barText($)).toContain('1 running')
})

test('agents: a type that may lack the step tool gets the conditional brief', async ($, on) => {
  const seen = agentEngine(on)
  await spawn($, { subagentType: 'statusline-setup' })
  expect(seen[0]?.prompt).toContain('only if')
  await spawn($, { subagentType: 'Explore' })
  expect(seen[1]?.prompt).not.toContain('only if')
  expect(seen[1]?.prompt).toContain('mcp__savvy-progress__step')
})

test('tasks: a failed TaskUpdate is not counted', async ($, on) => {
  engineBand(on)
  on('tool.call', (_$, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: '1', subject: 'One' } } }
    return { result: { success: false, taskId: String((e as { taskId?: string }).taskId), updatedFields: [], error: 'refused' } }
  })
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: 'one' } as never)
  // An unknown id, and a known one the tool refused: neither counts.
  await $.tool.call({ tool: 'TaskUpdate', taskId: '99', status: 'completed' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' } as never)
  expect(await barText($)).toContain('Tasks 0/1')
})

test('tasks: a teammate can complete a task the main session made', async ($, on) => {
  engineBand(on)
  on('tool.call', (_$, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: '1', subject: 'One' } } }
    return { result: { success: true, taskId: '1', updatedFields: ['status'] } }
  })
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: 'one' } as never)
  await $.tool.call({ tool: 'TaskUpdate', agentId: 'mate', taskId: '1', status: 'completed' } as never)
  expect(await barText($)).toContain('Done')
})

test('tool: an abandoned report goes stale, lets the task list in, then clears', async ($, on) => {
  agentEngine(on)
  await $.tool.call({ tool: PROGRESS, title: 'Job one', phase: 'delegate', total: 5, done: 2 } as never)
  await $.prompt.submit({ text: 'something else' } as never)
  expect(await barText($)).toContain('Job one')
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'y', activeForm: 'Doing y', status: 'in_progress' }] } as never)
  expect(await barText($)).toContain('Tasks 0/1')
  await $.prompt.submit({ text: 'again' } as never)
  await $.prompt.submit({ text: 'and again' } as never)
  expect(await barText($)).toBeUndefined()
})

test('tool: all steps done finishes the bar at the end of the turn', async ($, on) => {
  agentEngine(on)
  await $.tool.call({ tool: PROGRESS, title: 'Job two', phase: 'delegate', total: 2, done: 2 } as never)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ reason: 'answer', answer: 'ok', usage: null })
  expect(await barText($)).toContain('Done')
})

test('tasks: pending tasks survive a finished side report', async ($, on) => {
  engineBand(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  let n = 0
  on('tool.call', (_$, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: String(++n), subject: 'S' } } }
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: '1', updatedFields: ['status'] } }
    return { result: {} }
  })
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'TaskCreate', subject: 'S', description: 's' } as never)
  await $.tool.call({ tool: PROGRESS, title: 'Side job', total: 1, done: 1, finished: true } as never)
  await $.prompt.submit({ text: 'next' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' } as never)
  expect(await barText($)).toContain('Tasks 1/3')
})

test('agents: every subagent is briefed to report steps, and keeps its model', async ($, on) => {
  mock.clock(on)
  let seen: { prompt?: string; model?: string } = {}
  on('agent.spawn', (_$, e) => {
    seen = { prompt: e.prompt, model: e.model }
    return { model: e.model ?? e.parentModel, agentId: 'a1' }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.agent.spawn({
    tool_use_id: 't1',
    subagentType: 'general-purpose',
    description: 'Check the thing',
    prompt: 'Do the work.',
    model: 'claude-opus-5-5',
    provider: 'engine',
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
  } as never)
  expect(seen.prompt).toContain('Do the work.')
  expect(seen.prompt).toContain('mcp__savvy-progress__step')
  expect(seen.model).toBe('claude-opus-5-5')

  // The agent's own step reports land on its row.
  const step = await $.tool.call({ tool: 'mcp__savvy-progress__step', agentId: 'a1', total: 4, done: 2, note: 'Export' } as never)
  expect(step).toMatchObject({ result: 'ok' })
})

// The automatic bar: every main turn shows by itself after a while.
function turnEngine(on: TOn, inputTokens = 1e6) {
  const clock = mock.clock(on, { now: Date.parse('2026-10-25T18:00:00Z') })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  engineBand(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('tool.register', () => ({ value: {} }) as never)
  on('command.register', () => ({ value: { command: 'agents-info' } }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: 'claude-opus-5-5', input_tokens: inputTokens, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as never
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  return clock
}

const startTurn = async ($: T$) => {
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  await ($.turn.start as (e: unknown) => Promise<unknown>)({ text: 'go', turnId: 'T1' })
}

test('turn: an unreported turn shows after 10 seconds, counting steps', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await $.tool.call({ tool: 'Read', file_path: '/a' } as never)
  await clock.advance(3000)
  expect(await barText($)).toBeUndefined()
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.tool.call({ tool: 'mcp__savvy-progress__step', done: 1 } as never)
  await clock.advance(9000)
  const bar = await barText($)
  expect(bar).toContain('Working')
  expect(bar).toContain('2 steps')
  expect(bar).toContain('0:12')
})

test('turn: the turn ends green and clears at the next prompt', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(15000)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ reason: 'answer', answer: 'ok', usage: null })
  expect(await barText($)).toContain('Done')
  await $.prompt.submit({ text: 'next' } as never)
  expect(await barText($)).toBeUndefined()
})

test('turn: a quick turn never shows', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(4000)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ reason: 'answer', answer: 'ok', usage: null })
  expect(await barText($)).toBeUndefined()
})

test('turn: closing the bar keeps it closed for that turn', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(12000)
  expect(await barText($)).toContain('Working')
  await dismiss($)
  await clock.advance(5000)
  expect(await barText($)).toBeUndefined()
})

test('cost: the main session counts toward the panel totals', async ($, on) => {
  turnEngine(on)
  await startTurn($)
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: 'T1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for await (const _ of stream) void _
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'savvy-agents', props: { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } })
  // 1M input tokens on Opus 5.5 at $4 per million, eased on a live turn: more than nothing, at most the full $4.
  const row = await ui.find({ type: 'Text', text: /≈\$/ })
  expect(row).toBeDefined()
  const cost = Number(/≈\$([\d.]+)/.exec(String(row?.text))?.[1])
  expect(cost).toBeGreaterThan(0)
  expect(cost).toBeLessThanOrEqual(4)
})

test('cost: a small jump counts up one cent at a time', async ($, on) => {
  // 20K input tokens on Opus 5.5 at $4 per million: 8 cents.
  const clock = turnEngine(on, 20_000)
  await startTurn($)
  const cost = async () => {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'savvy-agents', props: { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } })
    const row = await ui.find({ type: 'Text', text: /≈\$/ })
    await ui.unmount()
    return /≈\$([\d.]+)/.exec(String(row?.text))?.[1]
  }
  expect(await cost()).toBe('0.00')
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: 'T1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for await (const _ of stream) void _
  const seen: string[] = []
  for (let i = 0; i < 20; i++) {
    const c = await cost()
    if (c && seen[seen.length - 1] !== c) seen.push(c)
    // Mid-count, the desktop header rolls each cent fast so the rolls do not cut each other off.
    // The header's first draw has nothing to roll from, so draw it a step earlier too.
    if (i === 2 || i === 3) {
      const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'savvy-agents', props: { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } })
      const svgs = await ui.findAll({ type: 'Svg' })
      await ui.unmount()
      if (i === 3) expect(String(svgs.find(x => String(x.props.alt).includes('≈'))?.props.source)).toContain('animation-duration:100ms')
    }
    await clock.advance(120)
  }
  expect(seen).toEqual(['0.00', '0.01', '0.02', '0.03', '0.04', '0.05', '0.06', '0.07', '0.08'])
})

test('glide: a finished step slides the fill forward, then settles', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await $.tool.call({ tool: PROGRESS, title: 'Glide job', phase: 'delegate', total: 4, done: 1 } as never)
  expect(await barText($)).not.toContain('@keyframes gl')
  await $.tool.call({ tool: PROGRESS, done: 2 } as never)
  const moving = (await barText($)) ?? ''
  expect(moving).toContain('@keyframes gl')
  await clock.advance(400)
  expect((await barText($)) ?? '').toMatch(/animation-delay:-4\d\dms/)
  await clock.advance(2000)
  expect(await barText($)).not.toContain('@keyframes gl')
})

// Fixes from the second review.
test('review: a stopped or failed turn leaves no Done', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(15000)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ reason: 'aborted', answer: '', usage: null })
  expect(await barText($)).toBeUndefined()
})

test('review: a closed bar stays closed through a turn no prompt started', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(12000)
  await dismiss($)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ reason: 'answer', answer: 'ok', usage: null })
  await ($.turn.start as (e: unknown) => Promise<unknown>)({ text: '', turnId: 'T2' })
  await clock.advance(15000)
  expect(await barText($)).toBeUndefined()
})

test('review: a denied call is not a step', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-10-25T18:00:00Z') })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  engineBand(on)
  on('tool.register', () => ({ value: {} }) as never)
  on('command.register', () => ({ value: { command: 'agents-info' } }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('tool.call', () => ({ deny: 'no' }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }) as never)
  await startTurn($)
  await $.tool.call({ tool: 'Bash', command: 'rm -rf /' } as never)
  await clock.advance(12000)
  expect(await barText($)).toContain('0 steps')
})

test('review: the drawing stays far under the size limit at full width with a crew', async ($, on) => {
  agentEngine(on)
  for (let i = 0; i < 6; i++) await spawn($, { subagentType: 'Explore' })
  await $.tool.call({ tool: PROGRESS, title: 'Wide job with a long title for the bar', phase: 'delegate', total: 200, done: 199 } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: { ...band, bodyColumns: 400 } })
  const svg = String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(svg.length).toBeLessThan(60000)
  expect(svg).toContain('+')
})

test('review: on a narrow row nothing is drawn left of the track', async ($, on) => {
  agentEngine(on)
  for (let i = 0; i < 4; i++) await spawn($)
  await $.tool.call({ tool: PROGRESS, title: 'A fairly long plan title here', phase: 'delegate', total: 4, done: 1 } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props: { ...band, bodyColumns: 40 } })
  const svg = String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(svg).not.toMatch(/transform="translate\(-\d/)
  expect(svg).not.toContain('NaN')
})

// Costumes follow what each crab is doing, on the bar.
const wears = (svg: string | undefined, costume: string) => (svg ?? '').includes(`c-${costume} run`) || (svg ?? '').includes(`c-${costume}"`)

test('costume: the bar crab dresses for its tool, holds it, then thinks', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await $.tool.call({ tool: 'Read', file_path: '/a' } as never)
  expect(wears(await barText($), 'heavy')).toBe(true)
  await clock.advance(800)
  await $.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'x', new_string: 'y' } as never)
  await clock.advance(200)
  expect(wears(await barText($), 'heavy')).toBe(true)
  await clock.advance(1200)
  expect(wears(await barText($), 'careful')).toBe(true)
  await clock.advance(2500)
  expect(wears(await barText($), 'thinker')).toBe(true)
})

test('costume: a command is a racer, a search command a detective, a web search a scout', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  expect(wears(await barText($), 'light')).toBe(true)
  await clock.advance(5000)
  await $.tool.call({ tool: 'Bash', command: 'rg "savvy" hooks' } as never)
  expect(wears(await barText($), 'heavy')).toBe(true)
  await clock.advance(5000)
  await $.tool.call({ tool: 'WebSearch', query: 'x' } as never)
  expect(wears(await barText($), 'explore')).toBe(true)
  await clock.advance(5000)
  await $.tool.call({ tool: 'mcp__visualize__show_widget', widget_code: '<svg/>' } as never)
  expect(wears(await barText($), 'painter')).toBe(true)
})

test('spinner: Claude Code draws its own spinner, with no crab or cost', async ($, on) => {
  turnEngine(on)
  await startTurn($)
  await $.tool.call({ tool: 'Read', file_path: '/repo/hooks/register.tsx' } as never)
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Spinner', props: { word: 'Sauteing', message: null, suffix: '…', mode: 'tool-use' } } as never)
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  expect(String((await ui.find({ type: 'Text' }))?.text ?? '')).toContain('engine')
  await ui.unmount()
})

// The reply cost rides beside the bar crab: the session's spend since the turn began.
async function barAlt($: T$, surface = 'desktop'): Promise<string> {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AbovePrompt', props: band })
  const svg = (await ui.findAll({ type: 'Svg' }))[0]
  const texts = (await ui.findAll({ type: 'Text' })).map(t => String(t.text ?? ''))
  await ui.unmount()
  return svg ? String(svg.props.alt) : texts.join(' | ')
}
const runStep = async ($: T$, turnId: string, index: number) => {
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId, index, model: 'claude-opus-5-5', messageCount: 1 })
  for await (const _ of stream) void _
}

test('reply cost: the bar shows what this reply cost, and a new reply starts over', async ($, on) => {
  // Each request: 20K input tokens on Opus 5.5 at $4 per million, 8 cents.
  const clock = turnEngine(on, 20_000)
  await startTurn($)
  await clock.advance(11000)
  expect(await barAlt($)).toContain('≈$0.00')
  await runStep($, 'T1', 0)
  await runStep($, 'T1', 1)
  expect(await barAlt($)).toContain('≈$0.16')
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  expect(await barAlt($)).toContain('≈$0.16')
  // The next reply counts from its own start, not the chat's.
  await $.prompt.submit({ text: 'next' } as never).catch(() => undefined)
  await ($.turn.start as (e: unknown) => Promise<unknown>)({ text: 'next', turnId: 'T2' })
  await clock.advance(11000)
  await runStep($, 'T2', 0)
  expect(await barAlt($)).toContain('≈$0.08')
})

test('reply cost: the terminal bar leads its status with the reply cost', async ($, on) => {
  const clock = turnEngine(on, 20_000)
  await startTurn($)
  await clock.advance(11000)
  await runStep($, 'T1', 0)
  expect(await barAlt($, 'terminal')).toContain('≈$0.08 · ')
})

test('reply cost: the bar draws the count beside the crab, rolling', async ($, on) => {
  const clock = turnEngine(on, 20_000)
  await startTurn($)
  await clock.advance(11000)
  await barText($)
  await runStep($, 'T1', 0)
  const bar = (await barText($)) ?? ''
  // A count from $0.00 to $0.08: the cents column rolls on keyframes, inside its clip.
  expect(bar).toContain('@keyframes rc')
  expect(bar).toContain('clip-path="url(#rcc)"')
  expect(bar).not.toContain('NaN')
})

test('reply cost: it rolls up without stepping back and lands on the new value', () => {
  countReply('k1', 0, 0)
  const c = countReply('k1', 8, 0)
  let last = 0
  for (let at = 0; at <= 4000; at += 20) {
    const v = countedAt(c, at)
    expect(v).toBeGreaterThanOrEqual(last)
    expect(v - last).toBeLessThanOrEqual(2)
    last = v
  }
  expect(last).toBe(8)
  // Ease-out: fast at first, slow to land.
  expect(countedAt(c, c.dur / 4)).toBeGreaterThan(4)
  // An estimate that ran ahead: a lower value holds what shows.
  expect(countReply('k1', 5, 5000).to).toBe(8)
  expect(countedAt(countReply('k1', 5, 5000), 5000)).toBe(8)
  // A big jump still lands within about 2.5 s.
  const big = countReply('k1', 308, 6000)
  expect(countedAt(big, 6000 + 2600)).toBe(308)
  expect(replyLabel(308)).toBe('≈$3.08')
})

test('reply cost: a rise mid-roll carries on at the same speed instead of restarting', () => {
  countReply('m1', 100, 0)
  const first = countReply('m1', 106, 0)
  const at = first.dur / 2
  const v = (c: typeof first, t: number) => c.from + (c.to - c.from) * (c.s * ((t - c.at) / c.dur) * (1 - (t - c.at) / c.dur) ** 2 + ((t - c.at) / c.dur) ** 2 * (3 - 2 * ((t - c.at) / c.dur)))
  const speedBefore = (v(first, at) - v(first, at - 1)) / 1
  const second = countReply('m1', 109, at)
  expect(Math.abs(second.from - v(first, at))).toBeLessThan(0.001)
  const speedAfter = (v(second, at + 1) - v(second, at)) / 1
  expect(Math.abs(speedAfter - speedBefore)).toBeLessThan(speedBefore * 0.1)
  expect(countedAt(second, at + second.dur)).toBe(109)
})

test('reply cost: the roll is one column per moving digit that wraps 9 to 0', () => {
  countReply('w1', 7, 0)
  const c = countReply('w1', 13, 0)
  const svg = countingSvg(c, 100)
  // $0.07 to $0.13: the cents and dimes digits move; the dollar digit does not.
  expect(svg).toContain('@keyframes rc5')
  expect(svg).toContain('@keyframes rc4')
  expect(svg).not.toContain('@keyframes rc2')
  expect(svg).toContain('linear both')
  // The cents column passes 9 and jumps from the bottom 0 to the top 0.
  expect(svg).toMatch(/translateY\(-140\.00px\)\}[\d.]+%\{transform:translateY\(0\.00px\)/)
  expect(svg).not.toContain('NaN')
  // Over: plain text.
  expect(countingSvg(c, c.dur + 10)).not.toContain('@keyframes')
  // $0.95 to $1.03: the dimes wheel ends past its wrap, on the top 0, with no spin back.
  countReply('w2', 95, 0)
  const d = countingSvg(countReply('w2', 103, 0), 0)
  const dimes = d.match(/@keyframes rc4\{(.*?)\}\}/)?.[1] ?? ''
  expect(dimes.endsWith('100.0000%{transform:translateY(-0.00px)') || dimes.endsWith('100.0000%{transform:translateY(0.00px)')).toBe(true)
})

test('reply cost: a jump of 10 cents or more pops a pill and ticks up the whole amount, fast then slow', () => {
  countReply('p1', 7, 0)
  // 9 cents: an ordinary cent-by-cent count, no pill.
  expect(countReply('p1', 16, 0).pop).toBeUndefined()
  const c = countReply('p1', 101, 5000)
  expect(c.pop).toBe(85)
  // Ease-out: past halfway in value by a quarter of the time, landing at about 2.4 s.
  expect(countedAt(c, 5000 + 600)).toBeGreaterThan(Math.round(16 + 85 / 2))
  expect(countedAt(c, 5000 + 2400)).toBe(101)
  let last = 0
  for (let at = 5000; at <= 7600; at += 40) {
    const v = countedAt(c, at)
    expect(v).toBeGreaterThanOrEqual(last)
    last = v
  }
  expect(countingSvg(c, 5100)).toContain('+$0.85')
  // The pill goes once the count has landed and held a moment.
  expect(countingSvg(c, 5000 + 2400 + 1300)).not.toContain('+$0.85')
})

test('reply cost: a new turn shows its own value at once', () => {
  countReply('t-old', 500, 0)
  expect(countedAt(countReply('t-new', 0, 10), 10)).toBe(0)
})

test('reply cost: a new reported plan mid-reply does not stop the count', async ($, on) => {
  const clock = turnEngine(on, 20_000)
  await startTurn($)
  await runStep($, 'T1', 0)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  await $.prompt.submit({ text: 'next' } as never).catch(() => undefined)
  await ($.turn.start as (e: unknown) => Promise<unknown>)({ text: 'next', turnId: 'T2' })
  await clock.advance(11000)
  await runStep($, 'T2', 0)
  // A new reported plan mid-reply: the reply cost goes on.
  await $.tool.call({ tool: PROGRESS, title: 'New job', phase: 'delegate', total: 3, done: 0 } as never)
  await runStep($, 'T2', 1)
  expect(await barAlt($)).toContain('≈$0.16')
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T2', reason: 'answer' })
  expect(await barAlt($)).toContain('≈$0.16')
})

test('reply cost: a finished turn keeps its cost while a helper goes on spending', async ($, on) => {
  const clock = turnEngine(on, 20_000)
  on('agent.spawn', (_$, e) => ({ model: e.model ?? e.parentModel, agentId: 'a1' }) as never)
  await startTurn($)
  await clock.advance(11000)
  await runStep($, 'T1', 0)
  await spawn($)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  const done = await barAlt($)
  const helper = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: 'H1', index: 0, model: 'claude-opus-5-5', messageCount: 1, agentId: 'a1' })
  for await (const _ of helper) void _
  expect(/≈\$[\d.]+/.exec(await barAlt($))?.[0]).toBe(/≈\$[\d.]+/.exec(done)?.[0])
})

test('reply cost: a stopped request leaves no estimate for the next reply', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-10-25T18:00:00Z') })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  engineBand(on)
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  let fail = false
  on('turn.step', async function* (_$, e) {
    if (fail) {
      yield { kind: 'text', index: 0, text: 'x'.repeat(4000) } as never
      throw new Error('stopped')
    }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { model: 'claude-opus-5-5', input_tokens: 500_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as never
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('tool.register', () => ({ value: {} }) as never)
  on('command.register', () => ({ value: { command: 'agents-info' } }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  await startTurn($)
  await runStep($, 'T1', 0)
  fail = true
  await runStep($, 'T1', 1).catch(() => undefined)
  await ($.turn.start as (e: unknown) => Promise<unknown>)({ text: 'again', turnId: 'T2' })
  await clock.advance(11000)
  expect(await barAlt($)).toContain('≈$0.00')
})

// The desktop band in a window like the one the show was sized on: 12 rows.
const roomy = { ...band, maxRows: 12 }

async function bandSvgs($: T$, props = roomy) {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'AbovePrompt', props })
  const svgs = (await ui.findAll({ type: 'Svg' })).map(x => ({ alt: String(x.props.alt), source: String(x.props.source), height: Number(x.props.height) }))
  await ui.unmount()
  return svgs
}

test('finish: the fill crawls to 100% from where the bricks reached, and the band holds only the bar', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  for (let i = 0; i < 6; i++) await $.tool.call({ tool: 'Read', file_path: '/a' } as never)
  await barText($)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  await clock.advance(100)
  const crawling = (await barText($)) ?? ''
  expect(crawling).toContain('animation:gl 1600ms')
  expect(crawling).not.toContain('class="cf"')
  // The % rolls up beside the clock as the fill crawls.
  expect(crawling).toContain('@keyframes pc')
  expect(await barAlt($)).toContain('Done · 0:11 · 100%')
  // No drawing above the bar while it crawls or after it reaches the flag.
  expect((await bandSvgs($)).map(x => x.alt.split(':')[0])).toEqual(['Done'])
  await clock.advance(1700)
  expect((await bandSvgs($)).map(x => x.alt.split(':')[0])).toEqual(['Done'])
  // Once the crawl is over, a redraw draws it no more.
  await clock.advance(8000)
  const after = (await barText($)) ?? ''
  expect(after).not.toContain('@keyframes pc')
  expect(after).toContain('100%')
})

test('finish: the terminal draws no Svg', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await steps($, 4)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: band })
  expect(await ui.findAll({ type: 'Svg' })).toEqual([])
  await ui.unmount()
})

test('finish: a bar first drawn after its turn ended shows Done at once, with no confetti', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  const bar = (await barText($)) ?? ''
  expect(bar).toContain('Done')
  expect(bar).not.toContain('class="cf"')
})

test('pull: the % follows the clock', async ($, on) => {
  turnEngine(on)
  await startTurn($)
  await $.tool.call({ tool: PROGRESS, title: 'Plan', phase: 'delegate', total: 4, done: 1 } as never)
  expect(await barAlt($)).toMatch(/Tasks 1\/4 · \d+:\d\d · 25%/)
})

// The panel: the context window and the background commands.
const paneProps = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} }
async function pane($: T$, surface = 'desktop') {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'Pane', requestId: 'savvy-agents', props: paneProps } as never)
  const svgs = (await ui.findAll({ type: 'Svg' })).map(x => ({ alt: String(x.props.alt), source: String(x.props.source) }))
  const texts = (await ui.findAll({ type: 'Text' })).map(t => String(t.text ?? ''))
  await ui.unmount()
  return { svgs, texts: texts.join(' | ') }
}

test('context: the panel shows the context window as the status line reads it', async ($, on) => {
  turnEngine(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await startTurn($)
  await ($.session.measure as (e: unknown) => Promise<unknown>)({ context: { tokens: 460_000, window: 1_000_000, percent: 46 }, rateLimits: [], changed: ['context'] })
  const shown = await pane($)
  const row = shown.svgs.find(x => x.alt.startsWith('Context'))
  expect(row?.alt).toBe('Context 46%')
  expect(row?.source).toContain('460k / 1M · 46%')
  expect((await pane($, 'terminal')).texts).toContain('46%')
  expect(ctxPercent({ tokens: 250_000, window: 1_000_000 })).toBe(25)
})

test('compact: the chip under the context bar compacts the conversation', async ($, on) => {
  turnEngine(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  let compacted = 0
  on('session.compact', () => {
    compacted++
    return { messages: [{ role: 'user', text: 'Summary of the conversation so far.', toolUses: [] }] } as never
  })
  await startTurn($)
  await ($.session.measure as (e: unknown) => Promise<unknown>)({ context: { tokens: 343_000, window: 1_000_000, percent: 34 }, rateLimits: [], changed: ['context'] })
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'savvy-agents', props: paneProps } as never)
  const chip = await ui.find({ type: 'Button', key: 'savvy-compact' } as never)
  expect(chip?.props.label).toBe('Compact')
  // 34%: orange, on the rounded Box around the button.
  const boxes = await ui.findAll({ type: 'Box' } as never)
  expect(boxes.some(b => b.props.backgroundColor === chipColors(34).bg && b.props.borderStyle === 'round')).toBe(true)
  await ui.press({ key: 'savvy-compact' })
  await ui.unmount()
  expect(compacted).toBe(1)
})

test('reply cost: the streaming estimate prices the prompt as read from the cache, not as last paid', () => {
  // The first request after a restart writes 500K tokens to the cache: about $4 on Opus 5.5.
  const written = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 500_000 }
  // The next one reads them back for about 10 cents; the estimate says so.
  expect(Math.round(promptEstimateUsd('claude-opus-5-5', written) * 1000)).toBe(100)
})

test('compact: where compaction cannot run on request, the chip runs the /compact command', async ($, on) => {
  mock.clock(on)
  mock.env(on, { LANG: 'en_US.UTF-8' })
  engineBand(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('tool.register', () => ({ value: {} }) as never)
  on('command.register', () => ({ value: { command: 'agents-info' } }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('turn.start', (_$, e) => ({ turnId: e.turnId }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('session.compact', () => {
    throw new Error('$.session.compact: not available in a headless (-p / SDK) session yet')
  })
  const sent: string[] = []
  on('command.run', (_$, e) => {
    sent.push(e.command)
    return { text: '' } as never
  })
  await startTurn($)
  await ($.session.measure as (e: unknown) => Promise<unknown>)({ context: { tokens: 600_000, window: 1_000_000, percent: 60 }, rateLimits: [], changed: ['context'] })
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'savvy-agents', props: paneProps } as never)
  await ui.press({ key: 'savvy-compact' })
  await ui.unmount()
  expect(sent).toEqual(['compact'])
})

test('compact: the chip is green to 25%, orange to 49%, red to 80%, deep purple above', () => {
  const green = chipColors(0).bg
  expect(chipColors(25).bg).toBe(green)
  const orange = chipColors(26).bg
  expect(orange).not.toBe(green)
  expect(chipColors(49).bg).toBe(orange)
  const red = chipColors(50).bg
  expect(red).not.toBe(orange)
  expect(chipColors(80).bg).toBe(red)
  const purple = chipColors(81).bg
  expect(purple).not.toBe(red)
  expect(chipColors(100).bg).toBe(purple)
  // The context bar changes color at the same points.
  expect(new Set([0, 25].map(ctxColor)).size).toBe(1)
  expect(new Set([26, 49].map(ctxColor)).size).toBe(1)
  expect(new Set([50, 80].map(ctxColor)).size).toBe(1)
  expect(new Set([81, 100].map(ctxColor)).size).toBe(1)
  expect(new Set([0, 26, 50, 81].map(ctxColor)).size).toBe(4)
})

test('compact: each chip fill is a see-through tint, so it reads by day and at night', () => {
  for (const pct of [0, 30, 60, 90]) {
    const { bg } = chipColors(pct)
    expect(bg).toMatch(/^#[0-9A-F]{8}$/)
    const alpha = parseInt(bg.slice(7), 16) / 255
    expect(alpha).toBeGreaterThan(0.2)
    expect(alpha).toBeLessThan(0.45)
    // The tint is its band's color on the context bar.
    expect(bg.slice(0, 7)).toBe(ctxColor(pct))
  }
})

test('background: a command sent to the background shows until its notification ends it', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-10-25T18:00:00Z') })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  engineBand(on)
  on('tool.call', (_$, e) => (e.tool === 'Bash' && (e as { run_in_background?: boolean }).run_in_background ? { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' } } : { result: {} }))
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('session.receive', (_$, e) => ({ text: e.text }) as never)
  await $.tool.call({ tool: 'Bash', command: 'npm test', description: 'Run the full web unit suite', run_in_background: true } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm run build', run_in_background: false } as never)
  await clock.advance(65_000)
  let shown = await pane($)
  expect(shown.svgs.some(x => x.alt === 'Run the full web unit suite: running')).toBe(true)
  expect(shown.texts).toContain('Background · 1')
  expect(shown.svgs.filter(x => x.alt.endsWith(': running') && x.source.includes('npm run build')).length).toBe(0)
  await $.prompt.submit({ text: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>' } as never).catch(() => undefined)
  shown = await pane($)
  expect(shown.texts).toContain('Background · 0')
  expect(shown.texts).toContain('✓ 1 finished')
})

test('background: a helper\'s background command stays off the panel', async ($, on) => {
  mock.clock(on)
  mock.env(on, { LANG: 'en_US.UTF-8' })
  engineBand(on)
  on('tool.call', () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b9' } }))
  await $.tool.call({ tool: 'Bash', agentId: 'a1', command: 'npm test', description: 'Helper suite', run_in_background: true } as never)
  const shown = await pane($)
  expect(shown.texts).not.toContain('Background')
  expect(shown.svgs.some(x => x.alt.includes('Helper suite'))).toBe(false)
})

test('background: TaskStop ends a row, and a command with no description is named by its command, not the cd', async ($, on) => {
  mock.clock(on)
  mock.env(on, { LANG: 'en_US.UTF-8' })
  engineBand(on)
  on('tool.call', (_$, e) => (e.tool === 'Bash' ? { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b2' } } : { result: {} }))
  await $.tool.call({ tool: 'Bash', command: 'cd ~/.claude/plugins/local/andrew-mods/savvy-progress && claude plugin test .', run_in_background: true } as never)
  let shown = await pane($)
  const row = shown.svgs.find(x => x.alt.endsWith(': running'))
  expect(row?.alt).toContain('claude plugin test .')
  expect(row?.alt).not.toContain('cd ~')
  await $.tool.call({ tool: 'TaskStop', task_id: 'b2' } as never)
  shown = await pane($)
  expect(shown.texts).toContain('✓ 1 finished')
})

// autoOpen `always`: the panel opens with each session, once.
function openEngine(on: TOn, opened: string[], attached: string[] = ['desktop']) {
  mock.clock(on)
  on('session.surfaces', () => ({ value: attached }) as never)
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('tool.register', () => ({ value: {} }) as never)
  on('command.register', () => ({ value: { command: 'agents-info' } }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
}
const startSession = ($: T$) =>
  $.session.start({ source: 'startup', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)

test('always (the default): the panel opens when the session starts, and only once', async ($, on) => {
  const opened: string[] = []
  openEngine(on, opened)
  await startSession($)
  expect(opened).toEqual(['savvy-agents'])
  // A reload runs session.start again: a panel the person closed stays closed.
  await startSession($)
  expect(opened).toEqual(['savvy-agents'])
})

test('always: a session that starts before the app window attaches opens the panel when it does', async ($, on) => {
  const opened: string[] = []
  // The roster is empty at start, as in a desktop session: an open then would be refused.
  const attached: string[] = []
  openEngine(on, opened, attached)
  on('session.attach', (_$, e) => ({ clientId: e.clientId }) as never)
  await startSession($)
  expect(opened).toEqual([])
  attached.push('desktop')
  await ($.session.attach as (e: unknown) => Promise<unknown>)({ surface: 'desktop', clientId: 'desktop:default' })
  expect(opened).toEqual(['savvy-agents'])
  // Another client joining later does not open it again.
  await ($.session.attach as (e: unknown) => Promise<unknown>)({ surface: 'mobile', clientId: 'mobile:default' })
  expect(opened).toEqual(['savvy-agents'])
})

for (const autoOpen of ['any', 'savvy'] as const) {
  test(`${autoOpen}: no panel at session start`, { options: { autoOpen } }, async ($, on) => {
    const opened: string[] = []
    openEngine(on, opened)
    await startSession($)
    expect(opened).toEqual([])
  })
}

test('pull: the crew stands on the track with no rope', async ($, on) => {
  turnEngine(on)
  await startTurn($)
  await $.tool.call({ tool: PROGRESS, title: 'No rope', phase: 'delegate', total: 4, done: 1 } as never)
  const bar = (await barText($)) ?? ''
  expect(bar).toContain('Tasks 1/4')
  expect(bar).not.toContain('#B48A57')
  expect(bar).not.toContain('<path d="M')
  expect(bar).toContain('class="c-')
})

// Bricks: all one size, merged in pairs when the track fills, set by the crab, then hammered.
const trackW = (svg: string) => Number(/class="k" x="0" y="29" width="([\d.]+)"/.exec(svg)?.[1] ?? 0)
const brickEnd = (svg: string) =>
  Math.max(0, ...[...svg.matchAll(/<rect x="([\d.]+)" y="29" width="([\d.]+)" height="9"[^>]*fill="#8f8cf4"/g)].map(m => Number(m[1]) + Number(m[2])))
const steps = async ($: T$, n: number) => {
  for (let i = 0; i < n; i++) await $.tool.call({ tool: 'Read', file_path: '/a' } as never)
}

// Each laid brick: its x and width.
const brickRects = (svg: string) =>
  [...svg.matchAll(/<rect x="([\d.]+)" y="29" width="([\d.]+)" height="9" rx="1.6" fill="#8f8cf4"/g)].map(m => ({ x: Number(m[1]), w: Number(m[2]) }))

test('bricks: every brick is the same size, and no brick moves when the next lands', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await steps($, 5)
  await clock.advance(2000)
  const five = brickRects((await barText($)) ?? '')
  expect(five.length).toBe(5)
  await steps($, 10)
  await clock.advance(2000)
  const fifteen = brickRects((await barText($)) ?? '')
  expect(fifteen.length).toBe(15)
  expect(new Set(fifteen.map(r => r.w)).size).toBe(1)
  expect(fifteen[0].w).toBeGreaterThan(BRICK_W - 6)
  expect(fifteen.slice(0, 5)).toEqual(five)
})

test('bricks: when the track fills, the bricks merge in pairs and each then stands for twice the steps', async ($, on) => {
  const room = 24 * BRICK_W
  expect(brickLayout(24, room)).toEqual({ per: 1, count: 24, building: 0, fit: 24 })
  // Step 25 does not fit: 24 bricks become 12 of 2 steps, and the 25th starts the 13th.
  expect(brickLayout(25, room)).toEqual({ per: 2, count: 12, building: 1, fit: 24 })
  expect(brickLayout(26, room)).toEqual({ per: 2, count: 13, building: 0, fit: 24 })
  expect(brickLayout(48, room)).toEqual({ per: 2, count: 24, building: 0, fit: 24 })
  expect(brickLayout(49, room)).toEqual({ per: 4, count: 12, building: 1, fit: 24 })
  expect(brickLayout(0, room)).toEqual({ per: 1, count: 0, building: 0, fit: 24 })

  // On the bar: past the first merge, the bricks are the same size as before and fill about half.
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await steps($, 4)
  await clock.advance(2000)
  const before = brickRects((await barText($)) ?? '')
  await steps($, 300)
  await clock.advance(2000)
  const svg = (await barText($)) ?? ''
  const after = brickRects(svg)
  expect(after[0].w).toBe(before[0].w)
  expect(new Set(after.map(r => r.w)).size).toBe(1)
  expect(svg.length).toBeLessThan(60000)
  expect(svg).not.toContain('NaN')
})

test('bricks: a step inside a merged brick shows it as an outline being built, with no brick coming down', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await steps($, 200)
  await clock.advance(2000)
  // Find a step count that leaves a brick half built, then take one more step.
  let svg = (await barText($)) ?? ''
  for (let i = 0; i < 8 && !svg.includes('stroke-dasharray="2 2"'); i++) {
    await steps($, 1)
    await clock.advance(2000)
    svg = (await barText($)) ?? ''
  }
  expect(svg).toContain('stroke-dasharray="2 2"')
  await steps($, 1)
  await clock.advance(200)
  const next = (await barText($)) ?? ''
  if (next.includes('stroke-dasharray="2 2"')) expect(next).not.toContain('class="set"')
  else expect(next).toContain('class="set"')
})

test('bricks: the crab lowers the new brick and steps up to it, then knocks it in with three blows and rests', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await steps($, 3)
  await clock.advance(200)
  const setting = (await barText($)) ?? ''
  expect(setting).toContain('class="set" style="animation-delay:-200ms"')
  expect(setting).toContain('@keyframes cw')
  // The hammering waits for the set to finish, and the crab walks while it sets.
  expect(setting).toContain('animation:hm 10000ms linear infinite both;animation-delay:400ms')
  expect(setting).not.toContain(' still"')
  await clock.advance(1300)
  const hammering = (await barText($)) ?? ''
  expect(hammering).not.toContain('class="set"')
  expect(hammering).toContain('animation:hm 10000ms linear infinite both;animation-delay:-900ms')
  // Between blows the lead crab stands still; its body dips, the brick gives and dust flies at each blow.
  expect(hammering).toContain(' still"')
  expect(hammering).toContain('animation:hb 10000ms')
  expect(hammering).toContain('animation:bj 10000ms')
  expect(hammering).toContain('animation:ds1 10000ms')
  expect(hammering).toContain('animation:sp1 10000ms')
  // Three blows, then rest until the cycle comes round.
  expect(hammering).toContain('24%,100%{transform:rotate(10deg)}')
  // Once the reply is answered the hammer rests.
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  expect((await barText($)) ?? '').not.toContain('animation:hm')
})

test('bricks: the engineer gives up its wrench for the hammer', async ($, on) => {
  const clock = turnEngine(on)
  await startTurn($)
  await clock.advance(11000)
  await $.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: 'b' } as never)
  const svg = (await barText($)) ?? ''
  expect(svg).toContain('c-careful')
  expect(svg).toContain('class="hm"')
  // The wrench's pixels sit at x 0-3 of the crab's grid, rows 10-13.
  expect(svg).not.toMatch(/<rect x="[012]" y="1[0-3]" width="1" height="1" fill="#8E929A"/)
})


// The panel's totals cover the whole chat: a new reported job never zeroes them.
const paneTotals = async ($: T$): Promise<string> => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'savvy-agents', props: { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } })
  const row = await ui.find({ type: 'Text', text: /≈\$/ })
  await ui.unmount()
  return String(row?.text)
}

test('totals: a new reported job keeps the chat totals and time', async ($, on) => {
  // Each request: 20K input tokens on Opus 5.5 at $4 per million, 8 cents.
  const clock = turnEngine(on, 20_000)
  await startTurn($)
  await $.tool.call({ tool: PROGRESS, title: 'First job', phase: 'delegate', total: 2, done: 0 } as never)
  await runStep($, 'T1', 0)
  await clock.advance(20_000)
  await $.tool.call({ tool: PROGRESS, finished: true, done: 2 } as never)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  // Idle time between replies does not count.
  await clock.advance(600_000)
  await $.prompt.submit({ text: 'next' } as never).catch(() => undefined)
  await ($.turn.start as (e: unknown) => Promise<unknown>)({ text: 'next', turnId: 'T2' })
  await $.tool.call({ tool: PROGRESS, title: 'Second job', phase: 'delegate', total: 3, done: 0 } as never)
  await runStep($, 'T2', 0)
  await clock.advance(30_000)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T2', reason: 'answer' })
  const shown = await paneTotals($)
  expect(shown).toContain('≈$0.16')
  expect(shown).toContain('40')
  expect(shown).toContain('0:50')
})

test('totals: the panel shows the chat cost the app reports', async ($, on) => {
  turnEngine(on, 20_000)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await startTurn($)
  await runStep($, 'T1', 0)
  await ($.session.measure as (e: unknown) => Promise<unknown>)({ context: { tokens: 20_000, window: 1_000_000, percent: 2 }, rateLimits: [], cost: { usd: 12.5 }, changed: ['cost'] })
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ turnId: 'T1', reason: 'answer' })
  expect(await paneTotals($)).toContain('≈$12.50')
})

test('tiles: a value too wide for its tile shrinks to fit, a short one stays 15 px', () => {
  // A 240 px pane has 76 px tiles.
  const tw = (240 - 12) / 3
  expect(tileFontSize('≈$12.34', tw)).toBe(15)
  expect(tileFontSize('2.4M', tw)).toBe(15)
  const big = tileFontSize('≈$1444.37', tw)
  expect(big).toBeLessThan(15)
  // 6 tabular digits at 0.62em plus ≈, $ and the point fit inside the padding.
  expect(big * (6 * 0.62 + 0.56 * 1.08 * 2 + 0.3 * 1.08)).toBeLessThanOrEqual(tw - 13)
  expect(big).toBeGreaterThanOrEqual(10)
  // A wide pane keeps the full size.
  expect(tileFontSize('≈$1444.37', (600 - 12) / 3)).toBe(15)
})

test('tiles: the header draws a long cost at the fitted size', async ($, on) => {
  turnEngine(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await startTurn($)
  await ($.session.measure as (e: unknown) => Promise<unknown>)({ cost: { usd: 1444.37 }, context: { tokens: 1, window: 1_000_000, percent: 0 }, rateLimits: [], changed: ['context'] })
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'savvy-agents', props: { ...paneProps, bodyColumns: 20 } } as never)
  const header = (await ui.findAll({ type: 'Svg' })).map(x => String(x.props.source)).find(x => x.includes('Cost'))
  await ui.unmount()
  const size = tileFontSize('≈$1444.37', (240 - 12) / 3)
  expect(size).toBeLessThan(15)
  expect(header).toContain(`font-size="${size}"`)
})

test('pane: the grid that sizes the pane counts the Compact chip', async ($, on) => {
  turnEngine(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await startTurn($)
  const gridH = async () => {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'savvy-agents', props: paneProps } as never)
    const grids = (await ui.findAll({ type: 'Svg' })).filter(x => String(x.props.alt) === 'dotted grid')
    await ui.unmount()
    return grids.reduce((h, g) => h + Number(g.props.height), 0)
  }
  const before = await gridH()
  await ($.session.measure as (e: unknown) => Promise<unknown>)({ context: { tokens: 300_000, window: 1_000_000, percent: 30 }, rateLimits: [], changed: ['context'] })
  // The context bar (34 px) and the chip's row add to the height.
  expect((await gridH()) - before).toBe(34 + CHIP_H)
})

test('restart: Tokens and Time come back from the store for the same chat', async ($, on) => {
  turnEngine(on)
  on('session.id', () => ({ value: 'chat-1' }) as never)
  mock.store(on, {
    chatTotals: {
      'chat-0': { tokens: 5, workMs: 5, at: 0 },
      'chat-1': { tokens: 2_400_000, workMs: 3_723_000, at: 0 },
    },
  })
  await $.session.start({ source: 'resume', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  const header = (await pane($)).svgs.find(x => x.alt.includes('tokens'))
  expect(header?.alt).toContain('2.4M tokens')
  expect(header?.alt).toContain('1:02:03')
})

test('restart: another chat starts from zero', async ($, on) => {
  turnEngine(on)
  on('session.id', () => ({ value: 'chat-2' }) as never)
  mock.store(on, { chatTotals: { 'chat-1': { tokens: 2_400_000, workMs: 3_723_000, at: 0 } } })
  await $.session.start({ source: 'startup', cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  const header = (await pane($)).svgs.find(x => x.alt.includes('tokens'))
  expect(header?.alt).toContain(', 0 tokens, 0:00')
})

test('restart: a finished turn saves the chat totals under the session id', async ($, on) => {
  const clock = turnEngine(on)
  on('session.id', () => ({ value: 'chat-1' }) as never)
  const db: Record<string, unknown> = { chatTotals: { 'chat-1': { tokens: 0, workMs: 0, at: 0 }, 'chat-0': { tokens: 9, workMs: 9, at: 0 } } }
  on('store.get', (_$, e) => ({ value: db[(e as { key: string }).key] }) as never)
  on('store.set', (_$, e) => {
    const { key, value } = e as { key: string; value: unknown }
    db[key] = JSON.parse(JSON.stringify(value))
    return { value: undefined } as never
  })
  await startTurn($)
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: 'T1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for await (const _ of stream) void _
  await clock.advance(42_000)
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ reason: 'answer', answer: 'ok', usage: null })
  await clock.advance(10)
  const saved = db.chatTotals as Record<string, { tokens: number; workMs: number }>
  expect(saved['chat-1'].tokens).toBe(1_000_000)
  expect(saved['chat-1'].workMs).toBe(42_000)
  expect(saved['chat-0'].tokens).toBe(9)
  // The chat just saved is the most recent.
  expect(Object.keys(saved)).toEqual(['chat-0', 'chat-1'])
})
