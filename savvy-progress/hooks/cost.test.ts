import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const PLUGIN = 'savvy-progress'
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } as const

type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

// One worker on `model`, known to the panel before any usage arrives; `request` is
// what each of its model requests reports.
const worker = async ($: Engine, on: On, model: string, request?: Usage) => {
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model, agentId: 'a1' }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('turn.step', async function* () {
    return { turnId: 'turn', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: request ? { model, ...request } : null } as never
  })
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'p', description: 'Priced work', subagentType: 'general-purpose', provider: 'engine', parentModel: model, background: false, fork: false } as never)
}

// One model request of the worker, as `turn.step` reports it.
const step = async ($: Engine, model: string) => {
  const stream = ($.turn.step as (e: unknown) => AsyncIterable<unknown>)({ turnId: 'turn', index: 0, model, messageCount: 1, agentId: 'a1' })
  for await (const _ of stream) void _
}

const shows = async ($: Engine, text: RegExp) => {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'Pane', requestId: 'savvy-agents', props: pane })
  return ui.find({ type: 'Text', text })
}

// List prices in USD per million tokens, cache writes at the 1-hour rate: a turn of
// 1M input, 1M output, 2M cache read and 1M cache write costs input + output + 2 × read + write.
const TURN: Usage = { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 2e6, cache_creation_input_tokens: 1e6 }
const PRICED: readonly (readonly [model: string, shown: string])[] = [
  ['claude-fable-5-1', '$80.50'], // 10 + 50 + 2 × 0.25 + 20
  ['claude-fable-5', '$82.00'], // 10 + 50 + 2 × 1 + 20
  ['claude-opus-5-5', '$32.40'], // 4 + 20 + 2 × 0.20 + 8
  ['claude-opus-5', '$41.00'], // 5 + 25 + 2 × 0.50 + 10
  ['claude-opus-4-8', '$41.00'],
  ['claude-sonnet-5-5', '$16.20'], // 2 + 10 + 2 × 0.10 + 4
  ['claude-sonnet-5', '$16.40'], // 2 + 10 + 2 × 0.20 + 4
  ['claude-sonnet-4-6', '$24.60'], // 3 + 15 + 2 × 0.30 + 6
  ['claude-haiku-5-5', '$0.82'], // 0.10 + 0.50 + 2 × 0.01 + 0.20
  ['claude-haiku-4-5', '$8.20'], // 1 + 5 + 2 × 0.10 + 2
]

for (const [model, shown] of PRICED) {
  test(`cost: a turn on ${model} shows ≈${shown}`, async ($, on) => {
    await worker($, on, model)
    await ($.turn.complete as (e: unknown) => Promise<unknown>)({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: { model, ...TURN } })

    expect(await shows($, new RegExp(`≈\\${shown} `))).toBeDefined()
  })
}

// Haiku 5.5 is priced by prompt length, per request: 120K of prompt is over the 100K line.
const LONG: Usage = { input_tokens: 20_000, output_tokens: 10_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 50_000 }

test('cost: a Haiku 5.5 request over 100K prompt tokens pays the long-prompt prices', async ($, on) => {
  await worker($, on, 'claude-haiku-5-5', LONG)
  await step($, 'claude-haiku-5-5')
  // (20K × 0.50 + 10K × 2.50 + 50K × 0.05 + 50K × 1.00) / 1M = 0.0875; at the short-prompt prices it is 0.0175.
  expect(await shows($, /≈\$0\.09 /)).toBeDefined()
})

test('cost: Haiku 4.5 has one price whatever the prompt length', async ($, on) => {
  await worker($, on, 'claude-haiku-4-5', LONG)
  await step($, 'claude-haiku-4-5')
  // (20K × 1 + 10K × 5 + 50K × 0.10 + 50K × 2) / 1M = 0.175
  expect(await shows($, /≈\$0\.1[78] /)).toBeDefined()
})

// The context bar: 130K tokens are 13% of Haiku 5.5's 1M window and 65% of Haiku 4.5's 200K.
for (const [model, percent] of [['claude-haiku-5-5', 13], ['claude-haiku-4-5', 65]] as const) {
  test(`context: ${model} fills to ${percent}% at 130K tokens`, async ($, on) => {
    await worker($, on, model, LONG)
    await step($, model)
    expect(await shows($, new RegExp(`ctx ${percent}%`))).toBeDefined()
  })
}

// The header tiles roll a changed digit up like an odometer, then settle as plain text.
test('roll: a changed digit in the header rolls up', async ($, on) => {
  const model = 'claude-opus-5-5'
  const clock = mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.spawn', () => ({ model, agentId: 'a1' }))
  on('turn.complete', () => ({ text: '' }) as never)
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'p', description: 'Rolling work', subagentType: 'general-purpose', provider: 'engine', parentModel: model, background: false, fork: false } as never)
  const header = async () => {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'savvy-agents', props: pane })
    const svgs = await ui.findAll({ type: 'Svg' })
    await ui.unmount()
    return String(svgs.find(s => String(s.props.alt).includes('≈'))?.props.source ?? '')
  }
  expect(await header()).toContain('≈$')
  expect(await header()).not.toContain('@keyframes rl')
  // ≈$0.00 to ≈$32.40 (one character longer, so digits line up from the right): the first 0 rolls up two places to 2 (36 px), the last 0 four to 4 (72 px).
  await ($.turn.complete as (e: unknown) => Promise<unknown>)({ agentId: 'a1', reason: 'answer', answer: 'ok', usage: { model, ...TURN } })
  const rolling = await header()
  expect(rolling.replace(/<[^>]+>/g, '')).toContain('≈$32.40')
  expect(rolling).toContain('@keyframes rl36')
  expect(rolling).toContain('@keyframes rl72')
  expect(rolling).toContain('fill-opacity="0"')
  expect(rolling).toContain('prefers-reduced-motion')
  // Once the roll has played, the cost is plain text again (the time tile may be rolling its own tick).
  await clock.advance(700)
  const settled = await header()
  expect(settled).not.toContain('rc-t0')
  expect(settled).toContain('>≈$32.40</text>')
})
