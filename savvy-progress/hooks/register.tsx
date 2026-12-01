import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Activity, AgentRun, BgTask, ContextUse, Flow, Panel, Phase, PlannedTask, Turn } from '../types'

const flow = atom({ plugin: 'savvy-progress', key: 'flow' } as const, null)
const agents = atom({ plugin: 'savvy-progress', key: 'agents' } as const, [])
const panel = atom({ plugin: 'savvy-progress', key: 'panel' } as const, {
  isCompact: false,
  isDoneCollapsed: false,
  autoOpenedFor: '',
})
const now = atom({ plugin: 'savvy-progress', key: 'now' } as const, 0)
// The main session's TaskCreate/TaskUpdate list, by task id, so the bar can count it.
const taskList = atom({ plugin: 'savvy-progress', key: 'taskList' } as const, {})
// The main session's turn, so the bar can show work nobody reported.
const turn = atom({ plugin: 'savvy-progress', key: 'turn' } as const, null as Turn | null)
// The whole chat's totals for the panel, main session and helpers. A new flow never resets them.
const chatTokens = atom({ plugin: 'savvy-progress', key: 'chatTokens' } as const, 0)
// The chat's cost as the app's own /cost totals it; null until the app reports one (the panel then uses `spend`).
const chatCost = atom({ plugin: 'savvy-progress', key: 'chatCost' } as const, null as number | null)
// How long the main session worked in finished turns; the live turn adds its own time.
const workMs = atom({ plugin: 'savvy-progress', key: 'workMs' } as const, 0)
// What the main session's crab is doing now, so it dresses for it.
const act = atom({ plugin: 'savvy-progress', key: 'act' } as const, null as Activity | null)
// An estimate of the main model request still streaming, 0 when none is out: the bar's
// reply cost counts it before the request reports what it really cost.
const stepCost = atom({ plugin: 'savvy-progress', key: 'stepCost' } as const, 0)
// Everything the session has spent, main and helpers. A new flow resets the panel's
// totals, never this: the bar's reply cost is measured on it.
const spend = atom({ plugin: 'savvy-progress', key: 'spend' } as const, 0)
// Commands Claude started in the background, for the panel.
const bgTasks = atom({ plugin: 'savvy-progress', key: 'bgTasks' } as const, [] as BgTask[])
// A compaction the Compact chip started is running: the chip says so and ignores presses.
const compacting = atom({ plugin: 'savvy-progress', key: 'compacting' } as const, false)
// The main session's context window, for the panel.
const ctxUse = atom({ plugin: 'savvy-progress', key: 'ctx' } as const, null as ContextUse | null)
// The prompt side of the main session's last request, the start of the next request's estimate.
let lastPromptUsd = 0
// The next request's prompt, priced as this one's prompt read back from the cache. Pricing it
// as this request was paid ran far ahead: the first request after a restart writes the whole
// context to the cache (about $4 at 500K tokens on Opus), and the count never steps back.
export const promptEstimateUsd = (model: string, u: Usage): number =>
  costOf(
    model,
    {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      cache_creation_input_tokens: 0,
    },
    true,
  )
// How much streamed text moves the estimate: about 100 tokens.
const ESTIMATE_EVERY_CHARS = 400

const TOOL = 'mcp__savvy-progress__progress'
const STEP_TOOL = 'mcp__savvy-progress__step'
// Added to the end of every subagent's brief (this fork briefs all agents, not
// only savvy workers). Agents skip step reporting when only the tool's
// description asks for it; the same request in the brief is followed.
// The brief adds text only: the agent's model and effort are never changed.
const STEP_BRIEF = `

Progress reporting: before any other work, call \`${STEP_TOOL}\` with \`total\` (your plan in 3-8 steps) and \`done: 0\`; call it again with \`done\` and a few-word \`note\` as each step finishes. It only draws a progress bar.`
// For agent types whose tool list may not include the step tool.
const STEP_BRIEF_SOFT = `

Progress reporting: only if \`${STEP_TOOL}\` is in your tool list, call it with \`total\` (your plan in 3-8 steps) and \`done: 0\` before other work, and again with \`done\` and a few-word \`note\` as each step finishes. If it is not in your list, ignore this paragraph.`
// Agent types that get every tool, the step tool included.
const FULL_TOOL_TYPES = new Set(['general-purpose', 'claude', 'Explore', 'Plan'])
const PANE = 'savvy-agents'
const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']
const TIERS: readonly string[] = ['fable', 'heavy', 'careful', 'medium', 'light']
// The tools' schemas are advice to the model, not a check: what a call may ask
// the band and the panel to draw is bounded here.
const MAX_TASKS = 200
const MAX_AFTER = 20
const MAX_TITLE = 120
// Background commands the panel remembers, finished ones included.
const MAX_BG = 30
const ACCENT = '#8f8cf4'
const DONE = '#5fbf8f'

type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
  tasks?: { title?: string; tier?: string; after?: number[] }[]
}

// ---------------------------------------------------------------------------
// Language: the `language` option, else Claude Code's `language` setting, else the
// process locale; English when nothing says Hebrew or Russian.

type Lang = 'en' | 'ru' | 'he'

const STRINGS = {
  en: {
    pane: 'Agents',
    cost: 'Cost',
    tokens: 'Tokens',
    time: 'Time',
    collapse: 'Collapse',
    expand: 'Expand',
    running: 'Running',
    finished: 'Finished',
    planned: 'Planned',
    empty: 'No subagents yet.',
    round: 'round',
    failed: 'error',
    after: 'after',
    tokensWord: 'tokens',
    agentsCount: 'agents',
    isRunning: 'running',
    isFinished: 'finished',
    isPlanned: 'planned',
    opened: 'Agents panel opened.',
    closed: 'Agents panel closed.',
    done: 'Done',
    plan: 'Plan',
    design: 'Design',
    tasks: 'Tasks',
    review: 'Review',
    busy: 'running',
    ctx: 'ctx',
    context: 'Context',
    background: 'Background',
    bgFinished: 'finished',
    compact: 'Compact',
    compacting: 'Compacting…',
    compactFailed: 'Could not compact',
    tier: { light: 'light', medium: 'medium', careful: 'careful', heavy: 'heavy', fable: 'fable', other: 'other' },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
  ru: {
    pane: 'Агенты',
    cost: 'Стоимость',
    tokens: 'Токены',
    time: 'Время',
    collapse: 'Свернуть',
    expand: 'Развернуть',
    running: 'Работают',
    finished: 'Завершены',
    planned: 'Запланированы',
    empty: 'Субагентов пока нет.',
    round: 'раунд',
    failed: 'ошибка',
    after: 'после',
    tokensWord: 'токенов',
    agentsCount: 'агентов',
    isRunning: 'работает',
    isFinished: 'завершён',
    isPlanned: 'запланирована',
    opened: 'Панель агентов открыта.',
    closed: 'Панель агентов закрыта.',
    done: 'Готово',
    plan: 'План',
    design: 'Дизайн',
    tasks: 'Задачи',
    review: 'Ревью',
    busy: 'в работе',
    ctx: 'ctx',
    context: 'Контекст',
    background: 'В фоне',
    bgFinished: 'завершено',
    compact: 'Сжать',
    compacting: 'Сжатие…',
    compactFailed: 'Не удалось сжать',
    tier: { light: 'light', medium: 'medium', careful: 'careful', heavy: 'heavy', fable: 'fable', other: 'other' },
    effort: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  },
  he: {
    pane: 'סוכנים',
    cost: 'עלות',
    tokens: 'טוקנים',
    time: 'זמן',
    collapse: 'כיווץ',
    expand: 'הרחבה',
    running: 'פועלים',
    finished: 'הסתיימו',
    planned: 'מתוכננים',
    empty: 'עדיין אין סוכנים.',
    round: 'סבב',
    failed: 'שגיאה',
    after: 'אחרי',
    tokensWord: 'טוקנים',
    agentsCount: 'סוכנים',
    isRunning: 'פועל',
    isFinished: 'הסתיים',
    isPlanned: 'מתוכנן',
    opened: 'חלונית הסוכנים נפתחה.',
    closed: 'חלונית הסוכנים נסגרה.',
    done: 'הושלם',
    plan: 'תכנון',
    design: 'עיצוב',
    tasks: 'משימות',
    review: 'בדיקה',
    busy: 'בעבודה',
    ctx: 'הקשר',
    context: 'הקשר',
    background: 'ברקע',
    bgFinished: 'הסתיימו',
    compact: 'דחיסה',
    compacting: 'דוחס…',
    compactFailed: 'הדחיסה נכשלה',
    tier: { light: 'קל', medium: 'בינוני', careful: 'זהיר', heavy: 'כבד', fable: 'פייבל', other: 'אחר' },
    effort: { low: 'נמוך', medium: 'בינוני', high: 'גבוה', xhigh: 'גבוה מאוד', max: 'מקסימלי' },
  },
} as const

// Module scope is fine here: session.start sets it again on every (re)load.
let lang: Lang = 'en'
const tr = () => STRINGS[lang]

// Hebrew draws every row mirrored: crab and title on the right, numbers on the left.
const isRtl = () => lang === 'he'

// Tier and effort words as shown; anything unknown shows as it came.
const tierWord = (tier: string): string => (tr().tier as Record<string, string>)[tier] ?? tier
const effortWord = (effort: string): string => (tr().effort as Record<string, string>)[effort] ?? effort

const isRussian = (v: unknown): boolean => typeof v === 'string' && /^(ru|russian|рус)/i.test(v.trim())
const isHebrew = (v: unknown): boolean => typeof v === 'string' && /^(he|iw|hebrew|עברית)/i.test(v.trim())
const langOf = (v: unknown): Lang => (isHebrew(v) ? 'he' : isRussian(v) ? 'ru' : 'en')

async function detectLang($: EngineInterface, option: unknown): Promise<Lang> {
  if (option === 'en' || option === 'ru' || option === 'he') return option
  try {
    const settings = (await $.settings.read()) as Record<string, unknown>
    if (typeof settings.language === 'string' && settings.language.trim()) return langOf(settings.language)
  } catch {
    // No settings: fall through to the locale.
  }
  const locale = (await $.env.get('LC_ALL')) || (await $.env.get('LC_MESSAGES')) || (await $.env.get('LANG'))
  return langOf(locale)
}

const blank = (): Flow => ({
  title: 'savvy-flow',
  total: 0,
  done: 0,
  running: 0,
  phase: 'plan',
  isFinished: false,
  tasks: [],
})

const isNewFlow = (prev: Flow | null, input: ProgressInput): boolean =>
  !prev || prev.isFinished || (input.title !== undefined && clip(input.title.trim(), MAX_TITLE) !== prev.title)

// Only a known tier is kept: the name is later a key into the tier tables.
const tierName = (v: string): string => {
  const t = v.replace(/^savvy-/, '').trim().toLowerCase()
  return TIERS.includes(t) ? t : ''
}

const cleanTasks = (tasks: ProgressInput['tasks']): PlannedTask[] | undefined =>
  tasks
    ?.filter(t => t.title?.trim())
    .slice(0, MAX_TASKS)
    .map(t => ({
      title: (t.title ?? '').trim(),
      tier: tierName(t.tier ?? ''),
      after: (t.after ?? []).filter(n => Number.isInteger(n) && n > 0).slice(0, MAX_AFTER),
    }))

const merge = (prev: Flow | null, input: ProgressInput): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const base = isNewFlow(prev, input) || !prev ? blank() : { ...blank(), ...prev }
  const tasks = cleanTasks(input.tasks) ?? base.tasks
  const total = Math.min(MAX_TASKS, Math.max(0, Math.round(input.total ?? (input.tasks ? tasks.length : base.total))))
  const done = Math.min(total || Infinity, Math.max(0, Math.round(input.done ?? base.done)))
  const phase = input.phase && PHASES.includes(input.phase) ? input.phase : base.phase
  return {
    ...base,
    title: clip(input.title?.trim() || base.title, MAX_TITLE),
    total,
    done,
    phase: input.finished ? 'close' : phase,
    isFinished: input.finished === true,
    tasks,
  }
}

const label = (f: Flow): string => {
  const s = tr()
  if (f.isFinished) return s.done
  if (f.phase === 'plan') return s.plan
  if (f.phase === 'design') return s.design
  if (!f.total) return `${f.running} ${s.busy}`
  return `${f.phase === 'review' ? s.review : s.tasks} ${f.done}/${f.total}`
}

const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

// Deterministic noise so the dither does not shimmer between redraws.
const noise = (x: number, y: number): number => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return s - Math.floor(s)
}

// The whole row is one SVG: the desktop wraps sibling elements onto new lines,
// so title, bar, percent and the crab live in one drawing; only the count and
// the dismiss are Buttons beside it.
const H = 22
const BAR_H = 16
const CRAB_W = 26
// The crab's drawing grid is 30 units wide, props included.
const CRAB_BOX = 30
const CELL = 3
const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

const xml = (s: string): string =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s)

// CJK, fullwidth forms and emoji advance about 1em; at 0.56em a Chinese title was sized at half its width and the bar drew over it.
// 中日韩文字、全角标点和 emoji 约占 1em；按 0.56em 算时中文标题宽度被低估近一半，进度条会压到标题上。
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF01-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

// Rough advance of system UI text, in em; good enough to size the title's slot.
const charEm = (ch: string): number =>
  WIDE.test(ch) ? 1 : /[\s.,:;'|!il1()[\]]/.test(ch) ? 0.3 : /[A-ZА-ЯЁmwшщжюМШЩЖЮ@%]/.test(ch) ? 0.72 : 0.56

const textWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)

// Cuts `s` to fit `maxW` pixels, with an ellipsis when it had to cut.
const fitText = (s: string, size: number, maxW: number): string => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

// ---------------------------------------------------------------------------
// Agents panel: every subagent of the session, plus the tasks the flow planned.

const TIER_COLOR: Record<string, string> = {
  fable: '#7F77DD',
  heavy: '#D85A30',
  careful: '#BA7517',
  medium: '#378ADD',
  light: '#1D9E75',
  painter: '#D4537E',
  thinker: '#9A9890',
  other: '#888780',
}

// What each savvy tier runs on, for planned tasks that have no run yet.
const colorOf = (tier: string): string => TIER_COLOR[tier] ?? '#888780'

const TIER_MODEL: Record<string, [model: string, effort: string]> = {
  fable: ['Fable', 'high'],
  heavy: ['Opus', 'xhigh'],
  careful: ['Opus', 'high'],
  medium: ['Opus', 'medium'],
  light: ['Opus', 'low'],
}

// "Opus · xhigh", with the effort word in the panel's language; '' for an unknown tier.
const tierModel = (tier: string): string => {
  const m = TIER_MODEL[tier]
  return m ? `${m[0]} · ${effortWord(m[1])}` : ''
}

// "Opus 5.5 · low" for a run, or just the model when no effort was seen.
const runModel = (a: AgentRun): string => (a.effort ? `${modelName(a.model)} · ${effortWord(a.effort)}` : modelName(a.model))

// USD per million tokens: input, output, cache read, cache write. The first row that
// matches a model id wins, so a release sits above its family.
// The engine reports tokens, not money, so the panel's cost is an estimate. It reports
// one cache-write count with no split by lifetime; writes are priced at the 1-hour
// rate (2x input), which is what Claude Code writes on a subscription.
type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

const PRICES: [RegExp, Price][] = [
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 4]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]

// Haiku 5.5 is priced by prompt length: a request whose prompt (input, cache reads and
// cache writes together) is over 100,000 tokens pays these prices instead.
const HAIKU_LONG_PROMPT = 100_000
const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

// `isRequest` says the usage is one model request, which is what a prompt-length price
// is set by; a turn's sum is priced at the model's ordinary prices.
const costOf = (model: string, u: Usage, isRequest: boolean): number => {
  const prompt = isRequest ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0
  const [i, o, r, w] = priceOf(model, prompt)
  return (
    ((u.input_tokens || 0) * i +
      (u.output_tokens || 0) * o +
      (u.cache_read_input_tokens || 0) * r +
      (u.cache_creation_input_tokens || 0) * w) /
    1e6
  )
}

// Haiku 4.5 and the Claude 3 models have a 200K window; the rest, Haiku 5.5 included, 1M.
const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

// `savvy-careful`, or `savvy-flow:savvy-careful` when the agents ship in a plugin.
const tierOf = (type: string): string => {
  const bare = type.replace(/^[^:]*:/, '')
  const t = bare.replace(/^savvy-/, '').toLowerCase()
  return Object.hasOwn(TIER_COLOR, t) && bare.startsWith('savvy-') ? t : 'other'
}

const modelName = (id: string): string => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  const [, family = '', major = '', minor] = m ?? []
  if (!family) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const tokensOf = (u: Usage): number =>
  (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)

const fmtTokens = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`

export const fmtCost = (usd: number): string => `$${usd.toFixed(2)}`

const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

const elapsed = (a: AgentRun, at: number): number => (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt

type Planned = PlannedTask & { n: number }

const plannedOf = (f: Flow | null, list: AgentRun[]): Planned[] => {
  if (!f || f.isFinished) return []
  const started = new Set(list.map(a => norm(a.description)))
  // Only savvy-flow work (a tier) waits in the panel as a planned row; an inline step has no agent to wait for.
  return (f.tasks ?? []).map((t, i) => ({ ...t, n: i + 1 })).filter(t => t.tier && !started.has(norm(t.title)))
}

const totals = (list: AgentRun[], at: number) => {
  const cost = list.reduce((s, a) => s + a.costUsd, 0)
  const tokens = list.reduce((s, a) => s + a.tokens, 0)
  const start = Math.min(...list.map(a => a.startedAt))
  const end = Math.max(...list.map(a => a.endedAt ?? Math.max(at, a.startedAt)))
  return { cost, tokens, time: list.length ? end - start : 0 }
}

// --- desktop drawings: each row is one SVG, as the band above the prompt is.

// The pane's backdrop: a dotted grid as tall as the content laid over it; the
// row SVGs are transparent, so it shows through between their marks.
const GRID_STEP = 16
// A Text or Button row on the desktop is about 20px; the grid errs taller.
const LINE_H = 24
// The engine refuses an Svg taller than 4096px, so a long grid is stacked from
// tiles of at most this height; a multiple of GRID_STEP keeps the dots aligned.
const GRID_TILE = 4096
const gridTiles = (H: number) => Array.from({ length: Math.ceil(H / GRID_TILE) }, (_, i) => Math.min(GRID_TILE, H - i * GRID_TILE))
const gridSvg = (W: number, H: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>.d{fill:#d9d8d4}@media (prefers-color-scheme: dark){.d{fill:#3a3a38}}</style>
<defs><pattern id="g" width="${GRID_STEP}" height="${GRID_STEP}" patternUnits="userSpaceOnUse"><circle class="d" cx="${GRID_STEP / 2}" cy="${GRID_STEP / 2}" r="1"/></pattern></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/>
</svg>`

const PANE_CSS = `<style>
.t{fill:#1f1f1f}.s{fill:#6b6b68}.m{fill:#9a9a96}.k{fill:#ecebe8}.ln{stroke:#e4e4e1}.tile{fill:#f4f3f0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.s{fill:#a8a8a4}.m{fill:#7d7d79}.k{fill:#2c2c2b}.ln{stroke:#333331}.tile{fill:#262625}}
.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}
</style>`

// Pixel Clawd from DockCrab (Clawdy): a 24×18 crab on a 30×28 grid, one costume per tier.
// The body keeps the brand clay; the tier's color lives in the costume's accent.
const CLAY = '#D97757'
const INK = '#1F1E1D'

// `cls` puts a pixel in a named group: `bd` (the default) is the body and its
// costume, `la`/`lb` the leg pairs, anything else a prop with its own motion.
type Fill = (x: number, y: number, w: number, h: number, c: string, cls?: string) => void

const stamp = (f: Fill, x: number, y: number, rows: string[], map: Record<string, string>, cls?: string): void =>
  rows.forEach((row, dy) => [...row].forEach((ch, dx) => map[ch] && f(x + dx, y + dy, 1, 1, map[ch] ?? '', cls)))

// `armCls` lets a raised claw travel with the prop it holds.
const crabBody = (f: Fill, armFront = 0, armCls?: string): void => {
  f(7, 10, 16, 12, CLAY)
  f(3, 14, 4, 4, CLAY)
  f(23, 14 + armFront, 4, 4, CLAY, armCls)
  f(9, 12, 2, 2, INK)
  f(19, 12, 2, 2, INK)
  f(7, 22, 2, 4, CLAY, 'la')
  f(17, 22, 2, 4, CLAY, 'la')
  f(11, 22, 2, 4, CLAY, 'lb')
  f(21, 22, 2, 4, CLAY, 'lb')
}

// Pure CSS, run by the compositor: no redraws. Periods divide one second, so the
// once-a-second redraw of a running row restarts them in phase. Every crab walks;
// each costume adds its prop's own motion on top.
const CRAB_CSS = `<style>
.run .la{animation:st .5s steps(1) infinite}.run .lb{animation:st .5s steps(1) infinite -.25s}
.run .bd{animation:bob .5s steps(1) infinite -.125s}
.run g{transform-box:fill-box}
@keyframes st{50%{transform:translateY(-1px)}}@keyframes bob{50%{transform:translateY(1px)}}
.c-fable.run{animation:float 1s ease-in-out infinite}
.c-fable.run .la,.c-fable.run .lb,.c-fable.run .bd{animation:none}
.c-fable.run .ant{animation:blink 1s steps(1) infinite}
.c-fable.run .star{animation:blink .5s steps(1) infinite -.25s}
@keyframes float{50%{transform:translateY(-2px)}}@keyframes blink{50%{opacity:.15}}
.c-heavy.run .it{animation:scan 1s steps(1) infinite}
.c-heavy.run .gl{animation:blink 1s steps(1) infinite -.5s}
@keyframes scan{25%{transform:translate(-1px,1px)}50%{transform:translate(-2px,2px)}75%{transform:translate(-1px,1px)}}
.c-careful.run .it{transform-origin:100% 100%;animation:twist .5s ease-in-out infinite}
@keyframes twist{50%{transform:rotate(-35deg)}}
.c-medium.run .pan{transform-origin:0 50%;animation:tilt 1s ease-in-out infinite}
.c-medium.run .egg{animation:flip 1s ease-in-out infinite}
@keyframes tilt{20%,40%{transform:rotate(-12deg)}}@keyframes flip{30%{transform:translateY(-5px) scaleY(-1)}60%{transform:translateY(0)}}
.c-light.run .la{animation-duration:.25s}.c-light.run .lb{animation-duration:.25s;animation-delay:-.125s}
.c-light.run .flag{transform-origin:0 50%;animation:wave .25s steps(1) infinite}
@keyframes wave{50%{transform:skewY(-12deg) scaleX(.85)}}
.c-explore.run .it{transform-origin:50% 100%;animation:fence .5s ease-in-out infinite}
@keyframes fence{50%{transform:rotate(25deg)}}
.c-painter.run .it{transform-origin:50% 100%;animation:dab .5s ease-in-out infinite}
@keyframes dab{50%{transform:rotate(-18deg) translateY(1px)}}
.c-thinker.run .la,.c-thinker.run .lb,.c-thinker.run .bd{animation:none}
.c-thinker.run .b1{animation:blink 1s steps(1) infinite}.c-thinker.run .b2{animation:blink 1s steps(1) infinite -.33s}.c-thinker.run .b3{animation:blink 1s steps(1) infinite -.66s}
@media (prefers-reduced-motion: reduce){.run,.run g{animation:none!important}}
</style>`

const COSTUMES: Record<string, (f: Fill, t: string) => void> = {
  // Fable: astronaut in a glass dome; floats instead of walking, the antenna and the star blink.
  fable: (f, t) => {
    crabBody(f)
    f(6, 7, 18, 1, '#E6E8EE'); f(5, 8, 1, 14, '#E6E8EE'); f(24, 8, 1, 14, '#E6E8EE'); f(6, 22, 18, 1, '#C9CCD2')
    f(6, 8, 18, 14, 'rgba(169,214,245,.32)'); f(8, 9, 2, 1, '#fff'); f(8, 10, 1, 2, '#fff')
    f(14, 4, 2, 3, '#C9CCD2'); f(14, 2, 2, 2, t, 'ant'); f(13, 18, 4, 2, t)
    f(27, 3, 1, 3, '#F5C542', 'star'); f(26, 4, 3, 1, '#F5C542', 'star')
  },
  // Heavy: detective with a deerstalker; the magnifier sweeps and glints.
  heavy: (f, t) => {
    crabBody(f, -4, 'it')
    stamp(f, 6, 3, ['......bbbbbb......', '....bbcbbcbbbb....', '...bbbbbbbbbbbb...', '..bcbbcbbcbbcbbb..', '.bbbbbbbbbbbbbbbb.', 'dddddddddddddddddd'], { b: '#7A4A26', c: '#A0703F', d: '#5A3519' })
    f(6, 9, 18, 1, t)
    stamp(f, 23, 1, ['.kkk.', 'k...k', 'k...k', 'k...k', '.kkk.'], { k: '#3A3A3C' }, 'it')
    f(24, 2, 3, 3, 'rgba(169,214,245,.7)', 'it'); f(25, 6, 1, 4, '#7A4A26', 'it'); f(24, 2, 1, 1, '#fff', 'gl')
  },
  // Careful: engineer in a hard hat; the wrench turns a bolt.
  careful: (f, t) => {
    crabBody(f)
    stamp(f, 6, 4, ['.....yyyyyyyy.....', '...yyyyyhhyyyyy...', '..yyyyyyhhyyyyyy..', '..yyyyyyhhyyyyyy..', '.yyyyyyyhhyyyyyyy.', 'dddddddddddddddddd'], { y: '#F5C542', h: '#FBE08A', d: '#C99A1E' })
    f(13, 5, 4, 2, t)
    stamp(f, 0, 10, ['.s.s', 'sss.', '.s..', '.s..'], { s: '#8E929A' }, 'it')
  },
  // Medium: chef, the toque traced from DockCrab's Sprites.chefHat; tosses the omelette.
  medium: (f, t) => {
    crabBody(f, -4, 'pan')
    stamp(f, 6, 0, ['........lll.......', '.......lllll......', '.wwwwgwwwwwwgwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwgwwwwwggwwwww', '.wwwwgwwwwwggwwwww', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.'], { w: '#F4F3EE', l: '#F7F6F2', g: '#D2D1C8', b: t, d: '#B45F43' })
    f(22, 8, 7, 2, '#4A4A48', 'pan'); f(26, 10, 1, 1, '#4A4A48', 'pan'); f(24, 7, 3, 1, '#F5B731', 'egg')
  },
  // Light: racer in a helmet; runs at double pace, the checkered flag flutters.
  light: (f, t) => {
    crabBody(f, -4)
    stamp(f, 6, 5, ['....rrrrrrrrrr....', '..rrrrrrwwrrrrrr..', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.kkkkkkkkkkkkkkkkr'], { r: t, w: '#F8F6F1', k: INK })
    f(25, 1, 1, 9, '#8E929A')
    stamp(f, 26, 1, ['wkwk', 'kwkw', 'wkwk'], { w: '#F8F6F1', k: INK }, 'flag')
  },
  // Explore: pirate scouting the code; the cutlass fences.
  explore: f => {
    crabBody(f)
    stamp(f, 5, 3, ['.kk..............kk.', '.kkk....kkkk....kkk.', '..kkkkkkkwwkkkkkkk..', '..kkkkkkkkkkkkkkkk..', '.gggggggggggggggggg.'], { k: '#55514C', w: '#F8F6F1', g: '#F5C542' })
    f(7, 11, 11, 1, INK); f(18, 11, 4, 3, INK)
    f(27, 6, 1, 9, '#C9CCD2', 'it'); f(26, 15, 3, 1, '#7A4A26', 'it')
  },
  // Painter: a beret, a brush that dabs, and a palette in the back claw.
  painter: (f, t) => {
    crabBody(f, -4, 'it')
    stamp(f, 6, 5, ['.....pppp.........', '..pppppppppppp....', '.pppppppppppppppp.', 'pppppppppppppppppp', '.dddddddddddddddd.'], { p: t, d: '#993556' })
    f(25, 2, 1, 8, '#7A4A26', 'it'); f(24, 0, 3, 2, '#378ADD', 'it')
    f(0, 15, 4, 3, '#F4F3EE'); f(0, 15, 1, 1, '#E24B4A'); f(2, 16, 1, 1, '#378ADD'); f(3, 15, 1, 1, '#F5C542')
  },
  // Thinker: thought bubbles rise and blink in turn; eyes look up.
  thinker: f => {
    crabBody(f)
    f(9, 11, 2, 1, '#F4F3EE'); f(19, 11, 2, 1, '#F4F3EE')
    f(21, 6, 2, 2, '#C9C8C2', 'b1'); f(24, 3, 3, 3, '#C9C8C2', 'b2'); f(26, 0, 4, 3, '#DAD9D3', 'b3')
  },
  other: f => crabBody(f),
}

const costumeOf = (type: string): string => (type === 'Explore' ? 'explore' : tierOf(type))

// The costume for the tool a crab is using: detective reads and searches, engineer
// edits, racer runs commands, scout browses, painter designs, thinker waits on the model.
// Keys are the costume table's own (heavy = detective, careful = engineer, light = racer).
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'TaskList', 'TaskGet'])
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'TodoWrite', 'TaskCreate', 'TaskUpdate'])
const LOOK_COMMAND = /^\s*(?:cd\s+\S+\s*(?:&&|;)\s*)?(?:rg|grep|egrep|find|fd|ls|cat|head|tail|less|wc|tree|stat|file|which|sed\s+-n|awk|jq|git\s+(?:log|status|diff|show|blame|grep|ls-files))\b/
const activityOf = (tool: string, input: Record<string, unknown>): string | undefined => {
  if (tool === 'Agent' || tool === 'ToolSearch' || tool === 'Skill') return undefined
  if (READ_TOOLS.has(tool)) return 'heavy'
  if (EDIT_TOOLS.has(tool)) return 'careful'
  if (tool === 'Bash') return LOOK_COMMAND.test(String(input.command ?? '')) ? 'heavy' : 'light'
  if (/^(WebSearch|WebFetch)$|browser|chrome|playwright|navigate|defuddle/i.test(tool)) return 'explore'
  if (/visualize|show_widget|^Artifact$|imagegen|image|higgsfield|canva|figma|design|svg|mockup/i.test(tool)) return 'painter'
  if (/read|search|list|get|query|find|fetch/i.test(tool)) return 'heavy'
  return 'careful'
}

// What a tool call is working on, short enough for the spinner line: a file's
// name, a search pattern, a command's start, a site's host, or the tool's name.
const clipLabel = (t: string, n = 32): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
const baseName = (p: unknown): string => String(p ?? '').split('/').filter(Boolean).pop() ?? ''
const hostOf = (u: unknown): string => /^[a-z]+:\/\/([^/?#]+)/i.exec(String(u ?? ''))?.[1] ?? ''
const labelOf = (tool: string, input: Record<string, unknown>): string => {
  if (tool === 'Grep' && input.pattern) return clipLabel(`"${String(input.pattern)}"`, 24)
  if (tool === 'Glob' && input.pattern) return clipLabel(String(input.pattern))
  if (tool === 'Bash' && input.command) {
    const cmd = String(input.command).split('\n')[0].replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, '').trim()
    return clipLabel(cmd)
  }
  if (tool === 'WebSearch' && input.query) return clipLabel(String(input.query))
  const file = input.file_path ?? input.notebook_path ?? input.path
  if (file) return clipLabel(baseName(file))
  const host = hostOf(input.url)
  if (host) return host
  return clipLabel(tool.includes('__') ? (tool.split('__').pop() ?? tool) : tool)
}

// A new costume waits until the current one has been worn this long, so a quick
// read in the middle of an edit does not flicker.
const COSTUME_HOLD_MS = 2000
// What is on screen at `at`, and since when. A waiting costume takes over once the
// current one has been worn for the hold; a crab whose last tool returned turns
// thinker once it has been idle, and its costume worn, for the hold.
const onScreen = (a: Activity | null | undefined, at: number): { cur: string; since: number } | undefined => {
  if (!a) return undefined
  const base = a.next && at - a.since >= COSTUME_HOLD_MS ? { cur: a.next, since: a.since + COSTUME_HOLD_MS } : { cur: a.cur, since: a.since }
  if (a.idleAt !== undefined && at - a.idleAt >= COSTUME_HOLD_MS && at - base.since >= COSTUME_HOLD_MS) {
    return { cur: 'thinker', since: Math.max(a.idleAt, base.since) + COSTUME_HOLD_MS }
  }
  return base
}

// A tool starts: its costume replaces the thinker at once; it replaces another tool
// costume only after that one has been worn for the hold.
const startActivity = (prev: Activity | null | undefined, cur: string, at: number): Activity => {
  const eff = onScreen(prev, at)
  if (!eff) return { cur, since: at }
  if (cur === eff.cur) return { cur, since: eff.since }
  if (eff.cur === 'thinker' || at - eff.since >= COSTUME_HOLD_MS) return { cur, since: at }
  return { cur: eff.cur, since: eff.since, next: cur }
}

// A tool returned: the crab is idle from now; the costume stays until onScreen says otherwise.
const endActivity = (prev: Activity | null | undefined, at: number): Activity | null | undefined =>
  prev ? { ...prev, idleAt: at } : prev

// What to draw now.
const shownCostume = (a: Activity | null | undefined, at: number): string | undefined => onScreen(a, at)?.cur
const runCostume = (a: AgentRun, at: number): string =>
  a.status === 'running' ? (shownCostume(a.activity, at) ?? costumeOf(a.type)) : costumeOf(a.type)

const CRAB_SCALE = 1.1

// A hammer in the back claw (crab grid 4,15), drawn pointing up from its grip. It swings
// counterclockwise down onto the track just behind the crab.
const hammerSvg = (h: Hammer): string =>
  `<g transform="translate(4,15)"><g class="hm"${h.delayMs !== undefined ? ` style="animation:hm ${HAMMER_CYCLE_MS}ms linear infinite both;animation-delay:${Math.round(h.delayMs)}ms"` : ''}>` +
  `<rect x="-0.75" y="-10" width="1.5" height="11" fill="#8A6A4A"/><rect x="-4" y="-13.5" width="7" height="3.5" fill="#5F5E5A"/><rect x="-4" y="-13.5" width="7" height="1" fill="#8E929A"/></g></g>`

// Body and props nest inside `bd` so a prop rides the bob and adds its own motion;
// legs stay outside it and step on their own. `mirror` flips the crab inside its
// own box (x .. x + CRAB_BOX * scale) so it faces left.
// The bar's lead crab holds a hammer in its back claw, so a prop held there (the
// engineer's wrench, the painter's palette) is left out. `delayMs` places the hammering
// cycle; left out, the hammer rests. `isStill` stops the legs and the bob between blows.
type Hammer = { delayMs?: number; isStill?: boolean }
const crab = (x: number, y: number, costume: string, dim = false, isWalking = false, scale = CRAB_SCALE, mirror = false, hammer?: Hammer): string => {
  const groups = new Map<string, string[]>([['bd', []]])
  const f: Fill = (cx, cy, w, h, c, cls = 'bd') => {
    if (hammer && cx < 4 && cy >= 9 && cy <= 19 && !(cx === 3 && cy >= 14)) return
    if (!groups.has(cls)) groups.set(cls, [])
    groups.get(cls)?.push(`<rect x="${cx}" y="${cy}" width="${w}" height="${h}" fill="${c}"/>`)
  }
  const draw = COSTUMES[costume] ?? ((g: Fill) => crabBody(g))
  draw(f, colorOf(costume))
  const group = (cls: string) => `<g class="${cls}">${(groups.get(cls) ?? []).join('')}</g>`
  const props = [...groups.keys()].filter(k => k !== 'bd' && k !== 'la' && k !== 'lb')
  // The hammer is drawn first, so its wind-up passes behind the crab's head.
  const body = `<g class="bd">${hammer ? hammerSvg(hammer) : ''}${(groups.get('bd') ?? []).join('')}${props.map(group).join('')}</g>`
  const place = mirror ? `translate(${x + CRAB_BOX * scale},${y}) scale(${-scale},${scale})` : `translate(${x},${y}) scale(${scale})`
  return `<g transform="${place}" opacity="${dim ? 0.45 : 1}" shape-rendering="crispEdges"><g class="c-${costume}${isWalking ? ' run' : ''}${hammer?.isStill ? ' still' : ''}">${body}${group('la')}${group('lb')}</g></g>`
}

// ---------------------------------------------------------------------------
// The bar above the prompt: a track the crew works on. Three states:
//   bricks  no known total: the crab lays a brick for each finished step
//   pull    a reported plan: the crew walks on the track beside the fill's head
//   done    green, the crew rests at the finish flag
// Every period divides one second, so the once-a-second redraw keeps motion in phase.

type BarView = {
  mode: 'bricks' | 'pull' | 'done'
  title: string
  status: string
  ratio: number
  steps: number
  /** Milliseconds since the newest step, while its brick is still being set. */
  freshMs?: number
  /** Milliseconds since the newest step: the hammer's swing is timed from it, so redraws keep its place. */
  sinceStepMs?: number
  /** The main crab's costume. */
  lead?: string
  /** Shorter forms of the status, tried in order when the row is narrow. */
  statusShort?: string[]
  crew: string[]
  more: number
  isWorking: boolean
  /** Where the fill stood before its last move and how long ago that was, to glide from there. */
  glide?: { from: number; elapsedMs: number; ms: number }
  /** The finish's %, counting up with the crawl: its values, one per step. */
  pctRun?: { values: string[]; stepMs: number; elapsedMs: number }
  /** The reply cost beside the lead crab: its drawing, laid out from x 0, and its width. */
  cost?: { svg: string; w: number }
}

const BAR_ROW_H = 40
const TRACK_Y = 29
const TRACK_H = 9
const MATE_S = 0.96
const MATE_W = CRAB_BOX * MATE_S
const MATE_GAP = 2
// The crab's feet sit on the track.
const MATE_Y = TRACK_Y - 26 * MATE_S + 1
// A new brick is lowered into place and the crab steps up to it over this long;
// then it knocks the brick in with three blows and rests the hammer.
const SET_MS = 600
// The hammering repeats on this cycle while the next step is a while coming: three
// blows (lift slowly, strike fast, bounce off the brick), then about 8 s of rest.
const HAMMER_CYCLE_MS = 10000
// When each blow lands, in ms into the cycle; the last is the heaviest.
const HAMMER_HITS = [420, 960, 1530]
const cyc = (ms: number): string => `${+((ms / HAMMER_CYCLE_MS) * 100).toFixed(2)}%`
// A short movement at each blow: `to` right after the hit, back to rest `back` ms later.
const atHits = (name: string, to: (k: number) => string, rest: string, back: number): string =>
  `@keyframes ${name}{0%{${rest}}` +
  HAMMER_HITS.map((h, k) => `${cyc(h - 10)}{${rest}}${cyc(h + 20)}{${to(k)}}${cyc(h + back)}{${rest}}`).join('') +
  `100%{${rest}}}`
// A speck that appears at each hit and flies (dx, dy) while it fades, then waits hidden.
const puffAt = (name: string, hits: number[], dx: number, dy: number, ms: number): string =>
  `@keyframes ${name}{0%{opacity:0;transform:none}` +
  hits
    .map(h => {
      const m = h === HAMMER_HITS[HAMMER_HITS.length - 1] ? 1.4 : 1
      return `${cyc(h - 1)}{opacity:0;transform:none}${cyc(h + 15)}{opacity:.95;transform:none}${cyc(h + ms)}{opacity:0;transform:translate(${+(dx * m).toFixed(1)}px,${+(dy * m).toFixed(1)}px)}${cyc(h + ms + 1)}{opacity:0;transform:none}`
    })
    .join('') +
  '100%{opacity:0;transform:none}}'
const HAMMER_CSS =
  '.bd g.hm{transform-box:view-box;transform-origin:0 0;transform:rotate(10deg)}' +
  // Lift (ease in and out), strike (accelerating), bounce off the brick, settle; the third blow winds up higher.
  '@keyframes hm{0%{transform:rotate(10deg);animation-timing-function:ease-in-out}' +
  '3%{transform:rotate(40deg);animation-timing-function:cubic-bezier(.55,0,1,.45)}4.2%{transform:rotate(-150deg);animation-timing-function:cubic-bezier(.2,.8,.4,1)}5%{transform:rotate(-130deg);animation-timing-function:ease-in}5.6%{transform:rotate(-149deg);animation-timing-function:ease-in-out}' +
  '8.4%{transform:rotate(40deg);animation-timing-function:cubic-bezier(.55,0,1,.45)}9.6%{transform:rotate(-150deg);animation-timing-function:cubic-bezier(.2,.8,.4,1)}10.4%{transform:rotate(-130deg);animation-timing-function:ease-in}11%{transform:rotate(-149deg);animation-timing-function:ease-in-out}' +
  '14.2%{transform:rotate(58deg);animation-timing-function:cubic-bezier(.6,0,1,.4)}15.3%{transform:rotate(-150deg);animation-timing-function:cubic-bezier(.2,.8,.4,1)}16.1%{transform:rotate(-127deg);animation-timing-function:ease-in}16.8%{transform:rotate(-150deg)}20%{transform:rotate(-150deg);animation-timing-function:ease-in-out}24%,100%{transform:rotate(10deg)}}' +
  // The crab's body dips with each blow, and the brick gives a little.
  atHits('hb', k => `transform:translateY(${k === 2 ? 1.2 : 0.8}px)`, 'transform:none', 120) +
  atHits('bj', k => `transform:translateY(${k === 2 ? 0.9 : 0.6}px)`, 'transform:none', 90) +
  // Dust off the brick at every blow, thrown further by the last; sparks only off the last.
  [[-4, -4], [1, -6], [4, -3]].map(([dx, dy], i) => puffAt(`ds${i + 1}`, HAMMER_HITS, dx, dy, 300)).join('') +
  [[-5, -9], [4, -10]].map(([dx, dy], i) => puffAt(`sp${i + 1}`, HAMMER_HITS.slice(-1), dx, dy, 220)).join('') +
  '.ds{opacity:0}.still.run .la,.still.run .lb,.still.run .bd{animation:none}'

// Bricks are all one size, as many as fit the room, about BRICK_W px each. When the track
// fills, the bricks merge in pairs: the fill drops back to half, and each brick then stands
// for twice as many steps (2, then 4, ...), laid when its last step is done.
export const BRICK_W = 26
export const brickLayout = (n: number, room: number): { per: number; count: number; building: number; fit: number } => {
  const fit = Math.max(2, Math.floor(room / BRICK_W))
  let per = 1
  while (Math.ceil(n / per) > fit) per *= 2
  return { per, count: Math.floor(n / per), building: n % per, fit }
}
// A finished step slides the fill forward over this long instead of jumping.
const GLIDE_MS = 1200
// A finish crawls the fill to the end more slowly.
const CRAWL_MS = 1600
// The glide's curve, cubic-bezier(.4,0,.2,1), as a function, so the finish's % follows the fill.
const glideEase = (x: number): number => {
  const [x1, y1, x2, y2] = [0.4, 0, 0.2, 1]
  const at = (t: number, a: number, b: number) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
  let lo = 0
  let hi = 1
  let t = x
  for (let i = 0; i < 24; i++) {
    t = (lo + hi) / 2
    if (at(t, x1, x2) < x) lo = t
    else hi = t
  }
  return at(t, y1, y2)
}
// Where the bricks reached on the last drawing, so a finish crawls on from there.
const brickMem = { ratio: 0 }

// The animation starts back at its own clock time (a negative delay), so the
// once-a-second redraw continues the slide rather than restarting it.
const glideCss = (delta: number, elapsedMs: number, ms = GLIDE_MS): string =>
  delta > 0.5
    ? `<style>.gl{animation:gl ${ms}ms cubic-bezier(.4,0,.2,1) both;animation-delay:-${Math.round(elapsedMs)}ms}@keyframes gl{from{transform:translateX(-${delta.toFixed(1)}px)}to{transform:none}}@media (prefers-reduced-motion: reduce){.gl{animation:none}}</style>`
    : ''

const BAR_CSS = `<style>
.t{fill:#1f1f1f}.m{fill:#76756f}.k{fill:#ebeae6}.kl{stroke:#d9d8d3}.gd{stroke:#c9c8c2}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.m{fill:#a3a29c}.k{fill:#353533}.kl{stroke:#4a4a47}.gd{stroke:#5e5d59}}
.tug{animation:tug 1s ease-in-out infinite}@keyframes tug{0%,100%{transform:translateX(0)}50%{transform:translateX(-1.2px)}}
.head{animation:head 1s ease-in-out infinite}@keyframes head{50%{opacity:.35}}
${HAMMER_CSS}
.set{animation:set ${SET_MS}ms cubic-bezier(.3,.7,.4,1) both}@keyframes set{0%{transform:translateY(-24px)}55%,100%{transform:none}}
.tw{animation:tw 1s ease-in-out infinite}.tw2{animation:tw 1s ease-in-out infinite -.5s}@keyframes tw{50%{opacity:.55}}
@media (prefers-reduced-motion: reduce){.tug,.head,.set,.cw,.tw,.tw2,.ds{animation:none!important}.bd g.hm{animation:none!important}}
</style>`

// A soft dithered fill: a calm wash, a tile of twinkling pixels repeated across it,
// and a denser tile near the head. Tiles keep the drawing a few KB at any width
// (the engine refuses an Svg past 131072 characters).
const DITHER_TILE = 24
const ditherDefs = (color: string): string => {
  const tile = (id: string, density: number, seed: number, size = DITHER_TILE) => {
    const cells: string[] = []
    for (let c = 0; c < size / 2; c++)
      for (let r = 0; r < TRACK_H / 2; r++)
        if (noise(c + seed, r) < density) cells.push(`<rect class="${noise(r, c + seed) < 0.5 ? 'tw' : 'tw2'}" x="${c * 2}" y="${r * 2}" width="1.6" height="1.6"/>`)
    return `<pattern id="${id}" width="${size}" height="${TRACK_H}" y="${TRACK_Y}" patternUnits="userSpaceOnUse"><g fill="${color}">${cells.join('')}</g></pattern>`
  }
  // Two light tiles of different widths (24 and 38 px) overlap, so the repeat is hard to see.
  return tile('dl', 0.26, 0) + tile('dm', 0.18, 57, 38) + tile('dh', 0.85, 31)
}

const ditherFill = (w: number, color: string): string => {
  if (w <= 0) return ''
  const headW = Math.min(w, Math.max(24, w * 0.25))
  return `<rect x="0" y="${TRACK_Y}" width="${w}" height="${TRACK_H}" rx="${TRACK_H / 2}" fill="${color}" opacity="0.42"/><rect x="0" y="${TRACK_Y}" width="${w}" height="${TRACK_H}" fill="url(#dl)"/><rect x="0" y="${TRACK_Y}" width="${w}" height="${TRACK_H}" fill="url(#dm)"/><rect x="${w - headW}" y="${TRACK_Y}" width="${headW}" height="${TRACK_H}" fill="url(#dh)"/><rect x="${Math.min(3, w / 2)}" y="${TRACK_Y + 1.2}" width="${Math.max(0, w - 6)}" height="1.2" rx="0.6" fill="#ffffff" opacity="0.32"/>`
}

const mate = (x: number, costume: string, isWalking: boolean): string => crab(x, MATE_Y, costume, false, isWalking, MATE_S)

const finishFlag = (x: number): string => {
  const cells: string[] = []
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) if ((r + c) % 2 === 0) cells.push(`<rect x="${x + 1 + c * 1.6}" y="${TRACK_Y - 15 + r * 1.6}" width="1.6" height="1.6"/>`)
  return `<rect x="${x}" y="${TRACK_Y - 15}" width="1" height="${15 + TRACK_H}" fill="#8E929A"/><rect x="${x + 1}" y="${TRACK_Y - 15}" width="6.4" height="4.8" fill="#F8F6F1"/><g fill="${INK}">${cells.join('')}</g>`
}

// Inside the track group, which Hebrew mirrors: the tag flips itself back so "+2" reads right.
const crewTag = (x: number, more: number): string =>
  more > 0
    ? `<text class="m" transform="translate(${x},0) scale(${isRtl() ? -1 : 1},1)" x="0" y="${MATE_Y + 12}"${isRtl() ? ' text-anchor="end"' : ''} font-family="${FONT}" font-size="10.5" font-weight="600">+${more}</text>`
    : ''

const barSvg = (v: BarView, W: number): string => {
  const rtl = isRtl()
  // The track wants at least this much; the status shortens, then the title, to keep it.
  const MIN_TRACK = 120
  const statuses = [v.status, ...(v.statusShort ?? [])]
  const fits = (st: string) => W - 18 - 14 - Math.min(textWidth(v.title, 13), 60) - (textWidth(st, 12) + 6) - 12 >= MIN_TRACK
  const status = statuses.find(fits) ?? statuses[statuses.length - 1] ?? ''
  // Bricks hold their places while the step count gains digits: its slot is sized for three.
  // Bricks measure the status as if every digit were 0, the step count three wide and the clock
  // 00:00, so the track (and every brick on it) keeps its size as the numbers change.
  const measured = v.mode === 'bricks' ? status.replace(/^\d+/, d => '0'.repeat(Math.max(3, d.length))).replace(/\d+/g, d => '0'.repeat(Math.max(2, d.length))) : status
  const statusW = textWidth(measured, 12) + 6
  const title = fitText(v.title, 13, Math.max(40, Math.min(W * 0.3, W - 18 - 14 - statusW - 12 - MIN_TRACK)))
  const BX = Math.round(18 + textWidth(title, 13) + 14)
  const BW = Math.max(60, Math.round(W - BX - statusW - 12))
  const color = v.mode === 'done' ? DONE : ACCENT
  // As many of the crew as fit in about half the track; the rest go to the "+N" tag.
  const room = Math.max(1, Math.floor((BW * 0.55 - (v.crew.length ? 16 : 0)) / (MATE_W + MATE_GAP)))
  const team = [v.lead ?? 'other', ...v.crew].slice(0, room)
  const more = v.more + (v.crew.length + 1 - team.length)
  const teamW = team.length * MATE_W + (team.length - 1) * MATE_GAP + (more ? 16 : 0)
  // The reply cost rides just past the crew. Inside the track group, which Hebrew
  // mirrors, so it flips itself back to read the right way round.
  const costW = v.cost ? v.cost.w + 4 : 0
  const costTag = (x: number): string => (v.cost ? `<g transform="translate(${x},0)${rtl ? ' scale(-1,1)' : ''}">${v.cost.svg}</g>` : '')
  let body = ''

  if (v.mode === 'pull') {
    const fillW = Math.round(BW * v.ratio)
    const lead = Math.max(0, Math.min(fillW + 6, BW - teamW - costW))
    const mates = team.map((c, i) => mate(lead + i * (MATE_W + MATE_GAP), c, v.isWorking)).join('')
    const delta = v.glide ? fillW - Math.round(BW * v.glide.from) : 0
    body =
      glideCss(delta, v.glide?.elapsedMs ?? 0, v.glide?.ms) +
      `<defs><clipPath id="fc"><rect class="gl" x="0" y="${TRACK_Y}" width="${fillW}" height="${TRACK_H}"/></clipPath></defs>` +
      `<g clip-path="url(#fc)">${ditherFill(fillW, color)}</g>` +
      `<g class="gl">` +
      (fillW > 2 ? `<rect class="head" x="${fillW - 2}" y="${TRACK_Y}" width="2" height="${TRACK_H}" rx="1" fill="${color}"/>` : '') +
      `<g class="${v.isWorking ? 'tug' : ''}">${mates}${crewTag(lead + team.length * (MATE_W + MATE_GAP), more)}</g>${costTag(lead + teamW + 4)}</g>`
  } else if (v.mode === 'bricks') {
    // The room left of the crew; a set width for the cost (up to ≈$999.99), so bricks don't shift as it grows.
    const room = Math.max(13, BW - teamW - Math.max(costW, textWidth('≈$999.99', REPLY_SIZE) + 8) - 8)
    const n = v.steps
    const { count, building, fit } = brickLayout(n, room)
    const bw = room / fit
    const edge = (i: number) => i * bw
    // A brick comes down only on the step that finishes it; a step inside a merged brick is hammering.
    const fresh = v.freshMs !== undefined && n > 0 && building === 0
    // The hammering cycle starts once the new brick is set and keeps its place through redraws.
    const swing = v.isWorking && n > 0 && v.sinceStepMs !== undefined ? SET_MS - v.sinceStepMs : undefined
    const brickSvg = (x: number, w: number) => {
      let mortar = ''
      for (let m = x + 12; m < x + w - 4; m += 12) mortar += `<rect x="${m.toFixed(1)}" y="${TRACK_Y + 2}" width="0.9" height="${TRACK_H - 2}" fill="#ffffff" opacity="0.3"/>`
      return `<rect x="${x.toFixed(1)}" y="${TRACK_Y}" width="${w.toFixed(1)}" height="${TRACK_H}" rx="1.6" fill="${ACCENT}"/><rect x="${(x + 0.8).toFixed(1)}" y="${TRACK_Y + 0.8}" width="${Math.max(0, w - 1.6).toFixed(1)}" height="1.4" rx="0.7" fill="#ffffff" opacity="0.35"/>${mortar}`
    }
    const w = Math.max(0.8, bw - 1.5)
    // The brick under the hammer gives at each blow: the one just set, or the outline of the one being built.
    const gives = (inner: string) => `<g style="animation:bj ${HAMMER_CYCLE_MS}ms linear infinite both;animation-delay:${Math.round(swing ?? 0)}ms">${inner}</g>`
    const bricks: string[] = []
    for (let i = 0; i < count; i++) {
      const isLast = i === count - 1
      // The newest brick, while it's set, is drawn over the crab that lowers it.
      if (isLast && fresh) continue
      bricks.push(isLast && !building && swing !== undefined ? gives(brickSvg(edge(i), w)) : brickSvg(edge(i), w))
    }
    if (building) {
      const outline = `<rect x="${(edge(count) + 0.5).toFixed(1)}" y="${TRACK_Y + 0.5}" width="${Math.max(0.8, w - 1).toFixed(1)}" height="${TRACK_H - 1}" rx="1.6" fill="none" stroke="${ACCENT}" stroke-width="1" stroke-dasharray="2 2"/>`
      bricks.push(swing !== undefined ? gives(outline) : outline)
    }
    // The crew stands at the end of the laid bricks, or of the one being built.
    const head = edge(count + (building ? 1 : 0))
    brickMem.ratio = Math.min(1, head / BW)
    const guide = `<line class="gd" x1="${head + teamW + costW + 6}" y1="${TRACK_Y + TRACK_H / 2}" x2="${BW - 4}" y2="${TRACK_Y + TRACK_H / 2}" stroke-width="1.2" stroke-dasharray="1.5 3.5" stroke-linecap="round"/>`
    // The lead crab stands still between blows; it walks only while setting a brick. Its body dips at each blow.
    const crew = team
      .map((c, i) => {
        const x = head + i * (MATE_W + MATE_GAP)
        if (i > 0) return crab(x, MATE_Y, c, false, v.isWorking, MATE_S)
        const lead = crab(x, MATE_Y, c, false, v.isWorking, MATE_S, false, { delayMs: swing, isStill: !fresh })
        return swing !== undefined ? `<g style="animation:hb ${HAMMER_CYCLE_MS}ms linear infinite both;animation-delay:${Math.round(swing)}ms">${lead}</g>` : lead
      })
      .join('')
    // Dust where the hammer lands, and sparks off the last blow, on the same beat.
    const hitX = head - 2
    const speck = (cls: string, k: number, x: number, color: string) =>
      `<rect class="ds" x="${x.toFixed(1)}" y="${TRACK_Y - 2}" width="1.6" height="1.6" fill="${color}" style="animation:${cls}${k} ${HAMMER_CYCLE_MS}ms linear infinite;animation-delay:${Math.round(swing ?? 0)}ms"/>`
    const dust =
      swing !== undefined
        ? [1, 2, 3].map(k => speck('ds', k, hitX - 2 + k * 1.6, '#9a9993')).join('') + [1, 2].map(k => speck('sp', k, hitX - 1 + k * 1.6, '#F5B731')).join('')
        : ''
    const crewBits = crew + crewTag(head + team.length * (MATE_W + MATE_GAP), more) + costTag(head + teamW + 4)
    let set = ''
    let walk = crewBits
    if (fresh) {
      // The new brick comes down from over the crab's head while the crab steps up to its end.
      const from = edge(count - 1)
      set = `<g class="set" style="animation-delay:-${Math.round(v.freshMs ?? 0)}ms">${brickSvg(from, w)}</g>`
      const dx = bw.toFixed(1)
      walk = `<style>.cw{animation:cw ${SET_MS}ms cubic-bezier(.4,0,.2,1) both}@keyframes cw{0%,25%{transform:translateX(-${dx}px)}100%{transform:none}}</style><g class="cw" style="animation-delay:-${Math.round(v.freshMs ?? 0)}ms">${crewBits}</g>`
    }
    body = bricks.join('') + guide + walk + set + dust
  } else {
    const start = Math.max(0, BW - teamW - 12)
    const delta = v.glide ? BW - Math.round(BW * v.glide.from) : 0
    const crawlMs = v.glide?.ms ?? CRAWL_MS
    const isGliding = delta > 0.5 && (v.glide?.elapsedMs ?? crawlMs) < crawlMs
    body =
      glideCss(delta, v.glide?.elapsedMs ?? 0, crawlMs) +
      `<defs><clipPath id="fc"><rect class="gl" x="0" y="${TRACK_Y}" width="${BW}" height="${TRACK_H}"/></clipPath></defs>` +
      `<g clip-path="url(#fc)">${ditherFill(BW, color)}</g>` +
      finishFlag(BW - 6) +
      `<g class="gl">${costTag(Math.max(0, start - costW))}${team.map((c, i) => mate(start + i * (MATE_W + MATE_GAP), c, isGliding)).join('')}${crewTag(start + team.length * (MATE_W + MATE_GAP), more)}</g>`
  }

  const track = `<rect class="k" x="0" y="${TRACK_Y}" width="${BW}" height="${TRACK_H}" rx="${TRACK_H / 2}"/><rect class="kl" x="0.25" y="${TRACK_Y + 0.25}" width="${BW - 0.5}" height="${TRACK_H - 0.5}" rx="${TRACK_H / 2}" fill="none" stroke-width="0.5"/>`
  const place = rtl ? `translate(${W - BX},0) scale(-1,1)` : `translate(${BX},0)`
  const titleAt = rtl ? `x="${W - 18}" direction="rtl" text-anchor="start"` : 'x="18"'
  const statusAt = rtl ? `x="4" direction="rtl" text-anchor="end"` : `x="${W - 4}" text-anchor="end"`
  const midY = TRACK_Y + TRACK_H / 2 + 4
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${BAR_ROW_H}" viewBox="0 0 ${W} ${BAR_ROW_H}">${BAR_CSS}${CRAB_CSS}
<circle cx="${rtl ? W - 6 : 6}" cy="${midY - 4}" r="3.5" fill="${color}"${v.isWorking ? ' class="head"' : ''}/>
<text class="t" ${titleAt} y="${midY}" font-family="${FONT}" font-size="13" font-weight="600">${xml(title)}</text>
<defs>${ditherDefs(color)}</defs>
<g transform="${place}">${track}${body}</g>
${statusSvg(v, status, W, midY, statusAt)}
</svg>`
}

// The status at the row's end. During a finish its % counts up with the crawl: the words
// before it stay put and the % rolls as an odometer, right-aligned where the status ends.
const statusSvg = (v: BarView, status: string, W: number, y: number, statusAt: string): string => {
  const final = v.pctRun?.values[v.pctRun.values.length - 1]
  if (!v.pctRun || !final || isRtl() || status !== v.status || !status.endsWith(final.trimStart()))
    return `<text class="m" ${statusAt} y="${y}" font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">${xml(status)}</text>`
  const head = status.slice(0, status.length - final.trimStart().length).trimEnd()
  // The width estimate runs short for digits and %: 7 px more keeps the space after the dot (3 px let "·100%" touch).
  const pctW = textWidth(final, 12) + textWidth(' ', 12) + 7
  return (
    `<text class="m" x="${W - 4 - pctW}" y="${y}" text-anchor="end" font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">${xml(head)}</text>` +
    `<g transform="translate(${W - 4},0)">${odometerSvg('pc', v.pctRun.values, v.pctRun.stepMs, v.pctRun.elapsedMs, { cls: 'm', size: 12, weight: 400 }, y, true)}</g>`
  )
}

const statusMark = (x: number, y: number, status: string, color: string): string => {
  if (status === 'running') return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
  if (status === 'done') return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#3B9C5F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  if (status === 'failed') return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#D0453F" stroke-width="1.8" stroke-linecap="round"/>`
  return `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="#9a9a96" stroke-width="1.4"/><path d="M${x} ${y - 2.5}v2.8l1.8 1.2" fill="none" stroke="#9a9a96" stroke-width="1.4" stroke-linecap="round"/>`
}

// Panel rows are laid out left to right; in Hebrew each box mirrors across the
// row (`mx`) and text hugs the mirrored side. `words` text may hold Hebrew and
// takes `direction="rtl"` (whose `start` is the right edge); numbers stay
// left to right so "≈$0.25" keeps its order.
const mx = (W: number, x: number, w = 0): number => (isRtl() ? W - x - w : x)

// Text that starts at x: left-aligned, or right-aligned at the mirrored x.
const startText = (W: number, x: number, y: number, words = true): string =>
  !isRtl()
    ? `x="${x}" y="${y}"`
    : `x="${W - x}" y="${y}"${words ? ' direction="rtl" text-anchor="start"' : ' text-anchor="end"'}`

// Text that ends at x: right-aligned, or left-aligned at the mirrored x.
const endText = (W: number, x: number, y: number, words = false): string =>
  !isRtl() ? `x="${x}" y="${y}" text-anchor="end"` : `x="${W - x}" y="${y}"${words ? ' direction="rtl" text-anchor="end"' : ''}`

const crabWidth = (scale: number): number => Math.round(CRAB_BOX * scale * 100) / 100

// A panel crab at x in a row of width W: on the mirrored side and facing left in Hebrew.
const rowCrab = (W: number, x: number, y: number, costume: string, dim = false, isWalking = false): string =>
  crab(mx(W, x, crabWidth(CRAB_SCALE)), y, costume, dim, isWalking, CRAB_SCALE, isRtl())

// The reply cost beside the bar crab: what the session spent since the turn began
// (main and helpers). It only climbs. A rise rolls the digits like an odometer: the cents
// digit turns without stopping on each cent, the digits to its left turn over as it wraps
// past 9, and the roll slows to a stop on the new value. A rise that arrives mid-roll
// carries on at the current speed instead of restarting. The roll is CSS keyframes inside
// the bar's own drawing, so it plays with no extra redraws; a redraw continues it from the
// clock (a negative delay). Module state: a reload starts it from the current value.
const REPLY_MIN_MS = 700
const REPLY_MAX_MS = 2500
const REPLY_MS_PER_CENT = 120
const REPLY_SIZE = 11.5
// The cost's baseline: beside the crab's body, just above the track.
const REPLY_Y = TRACK_Y - 4
// `from` can fall between two cents (a roll caught part way). `s` is how fast the roll
// starts: 3 starts fast and eases out; less carries on the speed of a roll under way.
// `pop` is a large jump (at least POP_CENTS arriving at once): a "+$x.xx" pill shows above
// the cost while it rolls up the whole amount.
export type ReplyCount = { key: string; from: number; to: number; at: number; dur: number; s: number; pop?: number }
const replyCount: ReplyCount = { key: '', from: 0, to: 0, at: 0, dur: 0, s: 3 }
const POP_CENTS = 10
// A pop's roll: 2.4 s for 30 cents or more, shorter for less.
const POP_MS = 2400
// The pill stays this long after the count lands, then fades.
const PILL_HOLD_MS = 900
const PILL_FADE_MS = 300

// The roll's progress at u in [0, 1]: it ends at rest and starts at slope s (3 is an ease-out cubic).
const rollCurve = (s: number, u: number): number => s * u * (1 - u) * (1 - u) + u * u * (3 - 2 * u)
const rollSlope = (s: number, u: number): number => s * (1 - u) * (1 - 3 * u) + 6 * u * (1 - u)

// The value a count shows at `at`, in cents, part way between two while it rolls.
const rollValue = (c: ReplyCount, at: number): number => {
  if (!c.dur || at >= c.at + c.dur) return c.to
  if (at <= c.at) return c.from
  return c.from + (c.to - c.from) * rollCurve(c.s, (at - c.at) / c.dur)
}

// How fast a count rolls at `at`, in cents per ms.
const rollSpeed = (c: ReplyCount, at: number): number =>
  !c.dur || at < c.at || at >= c.at + c.dur ? 0 : ((c.to - c.from) * rollSlope(c.s, (at - c.at) / c.dur)) / c.dur

export const replyLabel = (cents: number): string => `≈${fmtCost(cents / 100)}`

// The whole cents a count shows at `at`.
export const countedAt = (c: ReplyCount, at: number): number => Math.round(rollValue(c, at))

// A new turn shows its value as is; a higher value rolls up from what shows now; a
// lower one (a streamed estimate that ran ahead of the real cost) waits until it is passed.
export const countReply = (key: string, cents: number, at: number): ReplyCount => {
  const target = Math.max(0, Math.round(cents))
  if (replyCount.key !== key) Object.assign(replyCount, { key, from: target, to: target, at, dur: 0, s: 3, pop: undefined })
  else if (target > replyCount.to) {
    const from = rollValue(replyCount, at)
    const gap = target - from
    const speed = rollSpeed(replyCount, at)
    const arrived = target - replyCount.to
    const pop = arrived >= POP_CENTS ? arrived : undefined
    const dur = pop
      ? gap >= 30
        ? POP_MS
        : Math.max(900, gap * 80)
      : Math.min(REPLY_MAX_MS, Math.max(REPLY_MIN_MS, gap * REPLY_MS_PER_CENT))
    const s = pop || speed <= 0 ? 3 : Math.min(3, (speed * dur) / gap)
    Object.assign(replyCount, { from, to: target, at, dur, s, pop })
  }
  return { ...replyCount }
}

// A finished turn shows what it really cost: a roll under way finishes on it, and an
// estimate that ran ahead drops to it.
const settleReply = (key: string, cents: number, at: number): ReplyCount => {
  const to = Math.max(0, Math.round(cents))
  if (replyCount.key === key && to >= replyCount.to) return countReply(key, to, at)
  Object.assign(replyCount, { key, from: to, to, at: 0, dur: 0, s: 3, pop: undefined })
  return { ...replyCount }
}

// Each digit's place in a label like "≈$3.08": 1 for the last digit, then 10, 100 and up.
const digitPlaces = (label: string): number[] => {
  const chars = [...label]
  const out = chars.map(() => 0)
  let p = 1
  for (let i = chars.length - 1; i >= 0; i--)
    if (/\d/.test(chars[i])) {
      out[i] = p
      p *= 10
    }
  return out
}

// Where the wheel for place p stands at v cents, counting every digit it has passed:
// the cents wheel turns with v; a higher wheel moves only while the cents wheel goes 9 to 0.
const wheelAt = (p: number, v: number): number => {
  if (p === 1) return v
  const whole = Math.floor(v / p)
  return whole + Math.max(0, v - whole * p - (p - 1))
}

// A count drawn as a rolling odometer at x 0. Each digit that moves is a column of 0-9
// and 0 again, slid by keyframes sampled from the roll; when the wheel passes 9 the column
// jumps from the bottom 0 to the top 0, which looks the same. A column draws the whole
// label with every other character transparent, so the text engine places it exactly
// over the static glyph. Once the roll is over, or when the label changes length, it is
// plain text.
const ROLL_SAMPLE_MS = 40
const ROLL_MAX_WRAPS = 250
const rollSvg = (
  id: string,
  c: ReplyCount,
  at: number,
  font: { cls: string; size: number; weight: number },
  y: number,
  anchorEnd = false,
): string => {
  const attrs = `class="${font.cls}" font-family="${FONT}" font-size="${font.size}" font-weight="${font.weight}" font-variant-numeric="tabular-nums"${anchorEnd ? ' text-anchor="end"' : ''}`
  const elapsed = at - c.at
  const final = replyLabel(c.to)
  const startLabel = replyLabel(Math.floor(c.from))
  const shape = (s: string) => s.replace(/\d/g, '0')
  const plain = (label: string) => `<text ${attrs} x="0" y="${y}">${xml(label)}</text>`
  if (!c.dur || elapsed >= c.dur || shape(startLabel) !== shape(final) || (c.to - c.from) / 10 > ROLL_MAX_WRAPS)
    return plain(replyLabel(countedAt(c, at)))
  const valueAt = (t: number) => c.from + (c.to - c.from) * rollCurve(c.s, t / c.dur)
  // The time the roll reaches v cents.
  const timeOf = (v: number) => {
    let lo = 0
    let hi = c.dur
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2
      if (valueAt(mid) < v) lo = mid
      else hi = mid
    }
    return hi
  }
  const rowStep = Math.round(font.size * 1.25)
  const chars = [...final]
  const places = digitPlaces(final)
  const masked = (j: number, ch: string) => chars.map((x, i) => (i === j ? xml(ch) : `<tspan fill-opacity="0">${xml(x)}</tspan>`)).join('')
  const pctOf = (t: number) => (t / c.dur) * 100
  const samples = Math.max(12, Math.min(60, Math.round(c.dur / ROLL_SAMPLE_MS)))
  const moving = new Set<number>()
  let css = ''
  let cols = ''
  chars.forEach((_, i) => {
    const p = places[i]
    if (!p) return
    const w0 = wheelAt(p, c.from)
    const w1 = wheelAt(p, c.to)
    if (w0 === w1) return
    moving.add(i)
    // Each keyframe: a percent, the row showing (0 to 10), and a rank that wins a tie.
    const keys: { pct: number; row: number; rank: number }[] = []
    // The row at t. At the end, a wheel that only just reached a multiple of 10 shows the
    // bottom 0: its wrap would fall past 100%.
    const rowAt = (t: number, isEnd: boolean) => {
      const w = wheelAt(p, valueAt(t))
      const row = w - 10 * Math.floor(w / 10)
      return isEnd && row === 0 && wheelAt(p, valueAt(t - c.dur * 0.000002)) < w ? 10 : row
    }
    // Wraps: the wheel reaches a multiple of 10, at v = 10p·k.
    const wraps: number[] = []
    for (let k = Math.floor(c.from / (10 * p)) + 1; k * 10 * p <= c.to; k++) {
      const t = timeOf(k * 10 * p)
      wraps.push(pctOf(t))
      keys.push({ pct: pctOf(t), row: 10, rank: 2 })
      if (pctOf(t) + 0.0002 < 100) keys.push({ pct: pctOf(t) + 0.0002, row: 0, rank: 2 })
    }
    // The bends between straight stretches: each cent for the cents wheel (when there are
    // few), and where a higher wheel starts and stops turning.
    const bends: number[] = []
    if (p === 1) {
      if (c.to - c.from <= 80) for (let v = Math.floor(c.from) + 1; v < c.to; v++) bends.push(v)
    } else
      for (let k = Math.floor(c.from / p) + 1; k * p - 1 <= c.to; k++) {
        bends.push(k * p - 1)
        if (k % 10) bends.push(k * p)
      }
    bends.filter(v => v > c.from && v < c.to).forEach(v => {
      const t = timeOf(v)
      keys.push({ pct: pctOf(t), row: rowAt(t, false), rank: 1 })
    })
    for (let k = 0; k <= samples; k++) {
      const t = (k / samples) * c.dur
      const pct = pctOf(t)
      if (wraps.some(wp => Math.abs(wp - pct) < 0.002)) continue
      keys.push({ pct, row: rowAt(t, k === samples), rank: 0 })
    }
    const byPct = new Map<string, { row: number; rank: number }>()
    keys
      .sort((a, b) => a.pct - b.pct)
      .forEach(k => {
        const key = k.pct.toFixed(4)
        const had = byPct.get(key)
        if (!had || k.rank >= had.rank) byPct.set(key, k)
      })
    const frames = [...byPct.entries()].map(([pct, k]) => `${pct}%{transform:translateY(${(-k.row * rowStep).toFixed(2)}px)}`)
    css += `@keyframes ${id}${i}{${frames.join('')}}.${id}${i}{animation:${id}${i} ${Math.round(c.dur)}ms linear both;animation-delay:-${Math.round(elapsed)}ms}`
    cols += `<g class="${id}${i}">${Array.from({ length: 11 }, (_, r) => `<text ${attrs} x="0" y="${y + r * rowStep}">${masked(i, String(r % 10))}</text>`).join('')}</g>`
  })
  if (!moving.size) return plain(final)
  const base = chars.map((ch, i) => (moving.has(i) ? `<tspan class="${id}m" fill-opacity="0">${xml(ch)}</tspan>` : xml(ch))).join('')
  const w = textWidth(final, font.size) + 4
  return (
    `<style>${css}@media (prefers-reduced-motion: reduce){${[...moving].map(i => `.${id}${i}`).join(',')}{display:none}.${id}m{fill-opacity:1}}</style>` +
    // The window is one line tall, just the glyphs: rows above and below stay hidden mid-roll.
    `<defs><clipPath id="${id}c"><rect x="${anchorEnd ? -w - 2 : -2}" y="${y - font.size + 1}" width="${w + 4}" height="${font.size + 1.5}"/></clipPath></defs>` +
    `<text ${attrs} x="0" y="${y}">${base}</text><g clip-path="url(#${id}c)">${cols}</g>`
  )
}

// An odometer drawn at x 0: `values` are what it shows at each step, `stepMs` apart,
// `elapsedMs` into the run. Each character that changes is a column of the values it
// passes through, rolled by keyframes timed to its steps; a column draws the whole
// value with every other character transparent, so the text engine places it exactly
// over the static glyph. Once the run is over, or when the values differ in length,
// it is plain text. `id` keeps two odometers in one drawing apart.
const odometerSvg = (
  id: string,
  values: string[],
  stepMs: number,
  elapsedMs: number,
  font: { cls: string; size: number; weight: number },
  y: number,
  anchorEnd = false,
): string => {
  const attrs = `class="${font.cls}" font-family="${FONT}" font-size="${font.size}" font-weight="${font.weight}" font-variant-numeric="tabular-nums"${anchorEnd ? ' text-anchor="end"' : ''}`
  const final = values[values.length - 1] ?? ''
  const dur = (values.length - 1) * stepMs
  if (values.length < 2 || elapsedMs >= dur || values.some(v => [...v].length !== [...final].length)) {
    const k = values.length < 2 ? 0 : Math.min(values.length - 1, Math.max(0, Math.floor(elapsedMs / stepMs)))
    return `<text ${attrs} x="0" y="${y}">${xml(values[k] ?? final)}</text>`
  }
  const rowStep = Math.round(font.size * 1.25)
  const roll = Math.min(260, stepMs * 0.7)
  const pct = (ms: number) => Math.max(0, Math.min(100, (ms / dur) * 100)).toFixed(3)
  const chars = [...final]
  const masked = (j: number, ch: string) => chars.map((x, i) => (i === j ? xml(ch) : `<tspan fill-opacity="0">${xml(x)}</tspan>`)).join('')
  const moving = new Set<number>()
  let css = ''
  let cols = ''
  chars.forEach((_, i) => {
    const seq: { ch: string; k: number }[] = []
    values.forEach((v, k) => {
      const ch = [...v][i] ?? ''
      if (!seq.length || seq[seq.length - 1].ch !== ch) seq.push({ ch, k })
    })
    if (seq.length < 2) return
    moving.add(i)
    const m = seq.length - 1
    const frames = [`0%{transform:translateY(${m * rowStep}px)}`]
    seq.slice(1).forEach((r, j) => {
      const t = r.k * stepMs
      frames.push(`${pct(t - roll)}%{transform:translateY(${(m - j) * rowStep}px)}`, `${pct(t)}%{transform:translateY(${(m - j - 1) * rowStep}px)}`)
    })
    frames.push('100%{transform:none}')
    css += `@keyframes ${id}${i}{${frames.join('')}}.${id}${i}{animation:${id}${i} ${Math.round(dur)}ms cubic-bezier(.2,.9,.3,1) both;animation-delay:-${Math.round(elapsedMs)}ms}`
    cols += `<g class="${id}${i}">${seq.map((r, j) => `<text ${attrs} x="0" y="${y + (j - m) * rowStep}">${masked(i, r.ch)}</text>`).join('')}</g>`
  })
  const base = chars.map((ch, i) => (moving.has(i) ? `<tspan fill-opacity="0">${xml(ch)}</tspan>` : xml(ch))).join('')
  const w = textWidth(final, font.size) + 4
  return (
    `<style>${css}@media (prefers-reduced-motion: reduce){${[...moving].map(i => `.${id}${i}`).join(',')}{animation:none}}</style>` +
    // The window is one line tall, just the glyphs: rows above and below stay hidden mid-roll.
    `<defs><clipPath id="${id}c"><rect x="${anchorEnd ? -w - 2 : -2}" y="${y - font.size + 1}" width="${w + 4}" height="${font.size + 1.5}"/></clipPath></defs>` +
    `<text ${attrs} x="0" y="${y}">${base}</text><g clip-path="url(#${id}c)">${cols}</g>`
  )
}

// A pop's "+$x.xx" pill above the cost: it pops in, holds while the count ticks and a
// moment after, then fades. Timed from the count's start, so a redraw continues it.
const PILL_SIZE = 9.5
const popPill = (c: ReplyCount, elapsedMs: number, anchorEnd: boolean): string => {
  if (!c.pop) return ''
  const total = c.dur + PILL_HOLD_MS + PILL_FADE_MS
  if (elapsedMs >= total) return ''
  const text = `+${fmtCost(c.pop / 100)}`
  const w = Math.round(textWidth(text, PILL_SIZE) + 10)
  const x = anchorEnd ? -w : 0
  const hold = (((total - PILL_FADE_MS) / total) * 100).toFixed(2)
  const inAt = ((200 / total) * 100).toFixed(2)
  return (
    `<style>@keyframes pp{0%{opacity:0;transform:translateY(3px) scale(.85)}${inAt}%{opacity:1;transform:none}${hold}%{opacity:1;transform:none}100%{opacity:0;transform:none}}` +
    `.pp{transform-box:fill-box;transform-origin:center bottom;animation:pp ${Math.round(total)}ms cubic-bezier(.3,1.4,.5,1) both;animation-delay:-${Math.round(elapsedMs)}ms}` +
    `@media (prefers-reduced-motion: reduce){.pp{animation:none;opacity:0}}</style>` +
    `<g class="pp"><rect x="${x}" y="2" width="${w}" height="12" rx="6" fill="#EAF3DE"/>` +
    `<text x="${x + w / 2}" y="11" text-anchor="middle" font-family="${FONT}" font-size="${PILL_SIZE}" font-weight="600" font-variant-numeric="tabular-nums" fill="#27500A">${xml(text)}</text></g>`
  )
}

// The reply cost's roll beside the crab.
export const countingSvg = (c: ReplyCount, at: number, anchorEnd = false): string => {
  return popPill(c, at - c.at, anchorEnd) + rollSvg('rc', c, at, { cls: 't', size: REPLY_SIZE, weight: 600 }, REPLY_Y, anchorEnd)
}

const svg = (W: number, H: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${PANE_CSS}${CRAB_CSS}${body}</svg>`

// Odometer numbers in the header tiles: when a value changes, each changed
// digit rolls up from its old value to the new one (9 to 0 keeps rolling up).
// The static text keeps its own layout; a rolling digit hides its glyph there
// and is drawn as a clipped column over the same spot. The redraw passes a
// negative delay so a roll continues instead of restarting.
const ROLL_MS = 600
// A digit rolls this fast while the cost counts cent by cent, so each roll ends before the next cent.
const ROLL_FAST_MS = 100
const ROLL_STEP = 18
const rolls = new Map<string, { cur: string; prev: string; at: number; ms: number }>()

// A roll keeps the duration it started with, so a count that stops mid-roll does not replay it slowly.
const rollOf = (key: string, value: string, now: number, ms: number): { prev: string; elapsedMs: number; ms: number } => {
  const r = rolls.get(key)
  if (!r) {
    rolls.set(key, { cur: value, prev: value, at: -Infinity, ms })
    return { prev: value, elapsedMs: Infinity, ms }
  }
  if (r.cur !== value) Object.assign(r, { prev: r.cur, cur: value, at: now, ms })
  return { prev: r.prev, elapsedMs: now - r.at, ms: r.ms }
}

const ROLL_CSS = (shifts: number[]): string =>
  `<style>.rl{animation:${ROLL_MS}ms cubic-bezier(.2,.9,.3,1) both}${shifts
    .map(d => `.rl${d}{animation-name:rl${d}}@keyframes rl${d}{from{transform:translateY(${d}px)}to{transform:none}}`)
    .join('')}@media (prefers-reduced-motion: reduce){.rl{animation:none}}</style>`

// `x` is where the text starts (mirrored in Hebrew, where it ends there instead).
const rollingValue = (
  key: string,
  value: string,
  W: number,
  x: number,
  y: number,
  clip: { x: number; y: number; w: number; h: number },
  now: number,
  rollMs = ROLL_MS,
  font: { size: number; weight: number; cls: string } = { size: 15, weight: 600, cls: 't' },
): string => {
  const attrs = `class="${font.cls}" font-family="${FONT}" font-size="${font.size}" font-weight="${font.weight}" font-variant-numeric="tabular-nums"`
  const rowStep = font.size === 15 ? ROLL_STEP : Math.round(font.size * 1.2)
  const { prev, elapsedMs, ms } = rollOf(key, value, now, rollMs)
  const chars = [...value]
  const old = [...prev]
  const off = chars.length - old.length
  const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9'
  const rolling = chars.map((c, i) => elapsedMs < ms && isDigit(c) && isDigit(old[i - off]) && old[i - off] !== c)
  if (!rolling.some(Boolean)) return `<text ${attrs} ${startText(W, x, y, false)}>${xml(value)}</text>`

  // Each digit of a column is the whole value with every other character
  // transparent, so the text engine places it exactly where the static glyph sits
  // (digits are tabular, so swapping one never moves the rest).
  const masked = (j: number, digit: number) =>
    chars.map((c, i) => (i === j ? String(digit) : `<tspan fill-opacity="0">${xml(c)}</tspan>`)).join('')
  const shifts = new Set<number>()
  const id = `rc-${key}`
  let cols = ''
  chars.forEach((c, i) => {
    if (!rolling[i]) return
    const from = Number(old[i - off])
    const to = Number(c) > from ? Number(c) : Number(c) + 10
    const shift = (to - from) * rowStep
    shifts.add(shift)
    let col = ''
    for (let k = from; k <= to; k++) col += `<text ${attrs} ${startText(W, x, y + (k - to) * rowStep, false)}>${masked(i, k % 10)}</text>`
    const duration = ms === ROLL_MS ? '' : `animation-duration:${ms}ms;`
    cols += `<g class="rl rl${shift}" style="${duration}animation-delay:-${Math.round(elapsedMs)}ms">${col}</g>`
  })
  const shown = chars.map((c, i) => (rolling[i] ? `<tspan fill-opacity="0">${c}</tspan>` : xml(c))).join('')
  return (
    ROLL_CSS([...shifts]) +
    `<defs><clipPath id="${id}"><rect x="${clip.x}" y="${clip.y}" width="${clip.w}" height="${clip.h}"/></clipPath></defs>` +
    `<text ${attrs} ${startText(W, x, y, false)}>${shown}</text><g clip-path="url(#${id})">${cols}</g>`
  )
}

// The pane's own title already says "Agents": the header names the flow, if any.
const headerSvg = (W: number, title: string, t: ReturnType<typeof totals>, now: number): string => {
  const s = tr()
  const gap = 6
  const tw = (W - gap * 2) / 3
  const top = title ? 28 : 0
  const tile = (i: number, k: string, v: string, rollMs = ROLL_MS) =>
    `<rect class="tile" x="${mx(W, i * (tw + gap), tw)}" y="${top}" width="${tw}" height="40" rx="8"/>
<text class="s" ${startText(W, i * (tw + gap) + 9, top + 16)} font-family="${FONT}" font-size="11">${k}</text>
${rollingValue(`t${i}`, v, W, i * (tw + gap) + 9, top + 33, { x: mx(W, i * (tw + gap), tw), y: top + 19, w: tw, h: 19 }, now, rollMs, { size: tileFontSize(v, tw), weight: 600, cls: 't' })}`
  // Cost and tokens roll fast while they count up, so each cent gets its own roll.
  const countMs = isCostBehind() ? ROLL_FAST_MS : ROLL_MS
  return svg(
    W,
    headerHeight(title),
    `${title ? `<text class="t" ${startText(W, 0, 15)} font-family="${FONT}" font-size="14" font-weight="600">${xml(fitText(title, 14, W))}</text>` : ''}
${tile(0, s.cost, '≈' + fmtCost(t.cost), countMs)}${tile(1, s.tokens, fmtTokens(t.tokens), countMs)}${tile(2, s.time, fmtTime(t.time))}`,
  )
}

const headerHeight = (title: string): number => (title ? 72 : 44)

// A tile value's font size: 15 px, smaller when the value would run past the tile
// (a cost over $1,000 or a time in hours on a narrow pane). Half-pixel steps, at least 10 px.
// Tile values are semibold with tabular digits, so every digit is about 0.62em wide
// (textWidth counts a 1 as narrow) and the rest runs a little wider than regular text.
const TILE_PAD = 9
const tileTextWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + (ch >= '0' && ch <= '9' ? 0.62 : charEm(ch) * 1.08) * size, 0)
export const tileFontSize = (value: string, tileW: number): number => {
  const room = tileW - TILE_PAD - 4
  const at15 = tileTextWidth(value, 15)
  if (at15 <= room) return 15
  return Math.max(10, Math.floor(((15 * room) / at15) * 2) / 2)
}

// The main session's context window: how full it is, as the status line reads it.
const CTX_H = 34
// The Compact chip's row under the context bar: a round-bordered Box around a Button.
export const CHIP_H = 48
const fmtWindow = (n: number): string => (n >= 1e6 && n % 1e6 === 0 ? `${n / 1e6}M` : fmtTokens(n))
export const ctxPercent = (c: ContextUse): number =>
  Math.max(0, Math.min(100, Math.round(c.percent ?? (c.tokens !== undefined && c.window ? (c.tokens / c.window) * 100 : 0))))
// The Compact chip's color follows the fill: green to 25%, orange to 49%, red to 80%, purple above.
// The desktop draws a button's label in the theme's text color, dark by day and light at night,
// so each fill is a see-through tint of its color: over the light pane it reads as a pale tint,
// over the dark one as a deep one, and the label reads on both. The purple chip adds a solid border.
export const chipColors = (pct: number): { bg: string; border: string } =>
  pct > 80
    ? { bg: '#534AB759', border: '#7F77DD' }
    : pct >= 50
      ? { bg: '#E24B4A4D', border: '#E24B4A4D' }
      : pct > 25
        ? { bg: '#E8892B4D', border: '#E8892B4D' }
        : { bg: '#6399224D', border: '#6399224D' }
// The context bar's fill uses the chip's bands, in solid colors.
export const ctxColor = (pct: number): string => (pct > 80 ? '#534AB7' : pct >= 50 ? '#E24B4A' : pct > 25 ? '#E8892B' : '#639922')
const contextSvg = (W: number, c: ContextUse): string => {
  const pct = ctxPercent(c)
  const right = c.tokens !== undefined ? `${fmtTokens(c.tokens)} / ${fmtWindow(c.window)} · ${pct}%` : `– / ${fmtWindow(c.window)}`
  const fillW = Math.round((W * pct) / 100)
  return svg(
    W,
    CTX_H,
    `<text class="s" ${startText(W, 0, 14)} font-family="${FONT}" font-size="12">${xml(tr().context)}</text>
<text class="s" ${endText(W, W, 14)} font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">${xml(right)}</text>
<rect class="k" x="0" y="21" width="${W}" height="6" rx="3"/>${fillW > 0 ? `<rect x="${mx(W, 0, fillW)}" y="21" width="${fillW}" height="6" rx="3" fill="${ctxColor(pct)}"/>` : ''}`,
  )
}

// One background command: a terminal icon, what it runs, how long, and how it stands.
const BG_H = 28
const bgSvg = (W: number, b: BgTask, at: number): string => {
  const time = fmtTime((b.endedAt ?? Math.max(at, b.startedAt)) - b.startedAt)
  const timeW = textWidth(time, 12) + 8
  const textW = Math.max(20, W - 24 - timeW - 22)
  const ix = mx(W, 0, 15)
  const mark = b.status === 'running' ? 'running' : b.status === 'completed' ? 'done' : 'failed'
  return svg(
    W,
    BG_H,
    `<rect x="${ix + 0.6}" y="7.6" width="14" height="12" rx="3" fill="none" stroke="#9a9a96" stroke-width="1.2"/><path d="M${ix + 4} 11.5l2.5 2-2.5 2M${ix + 8} 16h3" fill="none" stroke="#9a9a96" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
<text class="t" ${startText(W, 24, 18)} font-family="${FONT}" font-size="13">${xml(fitText(b.label, 13, textW))}</text>
<text class="s" ${endText(W, W - 22, 18)} font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">${time}</text>
${statusMark(mx(W, W - 8), 14, mark, ACCENT)}`,
  )
}

// The task's own progress when the worker reports steps; a finished run is full.
const progressOf = (a: AgentRun): number | null => {
  if (a.status === 'done') return 1
  if (a.stepTotal) return Math.min(1, (a.stepDone ?? 0) / a.stepTotal)
  return null
}

const ctxOf = (a: AgentRun): number => (a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)

const agentSvg = (W: number, a: AgentRun, at: number): string => {
  const s = tr()
  const tier = tierOf(a.type)
  const color = colorOf(tier)
  const ctx = ctxOf(a)
  const textW = W - 42 - 22
  const meta = [runModel(a)]
  if (a.round > 1) meta.push(`${s.round} ${a.round}`)
  if (a.status === 'failed') meta.push(s.failed)
  const barW = textW
  const progress = progressOf(a)
  const stats = `${s.ctx} ${ctx}% · ${fmtTokens(a.contextTokens)}  ≈${fmtCost(a.costUsd)}  ${fmtTime(elapsed(a, at))}`
  const steps = a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' · ' + a.stepNote : ''}` : ''
  const stepsW = Math.max(0, barW - textWidth(stats, 11) - 12)
  // Without reported steps the bar falls back to the context, drawn grey.
  const fillW = Math.round(barW * (progress ?? ctx / 100))
  return svg(
    W,
    66,
    `${rowCrab(W, 0, 14, runCostume(a, at), false, a.status === 'running')}
<text class="t" ${startText(W, 42, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(a.description || a.type, 13, textW))}</text>
<text ${startText(W, 42, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(tier === 'other' ? a.type : tierWord(tier))}</tspan><tspan class="s">  ${xml(meta.join('  ·  '))}</tspan></text>
${steps && stepsW > 30 ? `<text class="t" ${startText(W, 42, 49)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(fitText(steps, 11, stepsW))}</text>` : ''}
<text class="s" ${endText(W, 42 + barW, 49, true)} font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${stats}</text>
<rect class="k" x="${mx(W, 42, barW)}" y="55" width="${barW}" height="4" rx="2"/><rect${progress === null ? ' class="m"' : ''} x="${mx(W, 42, fillW)}" y="55" width="${fillW}" height="4" rx="2"${progress === null ? '' : ` fill="${color}"`}/>
${statusMark(mx(W, W - 8), 16, a.status, color)}
<line class="ln" x1="0" y1="65.5" x2="${W}" y2="65.5"/>`,
  )
}

const plannedSvg = (W: number, p: Planned): string => {
  const tier = p.tier in TIER_COLOR ? p.tier : 'other'
  const color = colorOf(tier)
  const textW = W - 42 - 22
  const meta = [tierModel(tier)]
  if (p.after.length) meta.push(`${tr().after} ${p.after.join(', ')}`)
  return svg(
    W,
    46,
    `${rowCrab(W, 0, 6, tier, true)}
<text class="s" ${startText(W, 42, 18)} font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(`${p.n}. ${p.title}`, 13, textW))}</text>
<text ${startText(W, 42, 34)} font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(tierWord(tier))}</tspan><tspan class="m">  ${xml(meta.filter(Boolean).join('  ·  '))}</tspan></text>
${statusMark(mx(W, W - 8), 16, 'planned', color)}
<line class="ln" x1="0" y1="45.5" x2="${W}" y2="45.5"/>`,
  )
}

const compactSvg = (W: number, list: AgentRun[], planned: Planned[], t: ReturnType<typeof totals>, at = 0): string => {
  const icons = [
    ...list.filter(a => a.status === 'running').map(a => ({ k: runCostume(a, at), c: colorOf(tierOf(a.type)), s: 'running', dim: false })),
    ...list.filter(a => a.status !== 'running').map(a => ({ k: costumeOf(a.type), c: colorOf(tierOf(a.type)), s: a.status, dim: false })),
    ...planned.map(p => ({ k: p.tier in TIER_COLOR ? p.tier : 'other', c: colorOf(p.tier), s: 'planned', dim: true })),
  ]
  const fit = Math.max(1, Math.floor((W - 150) / 36))
  const shown = icons.slice(0, fit)
  const more = icons.length - shown.length
  const body = shown
    .map((ic, i) => rowCrab(W, i * 36, 0, ic.k, ic.dim, ic.s === 'running') + (ic.s === 'running' ? `<circle class="live" cx="${mx(W, i * 36 + 32)}" cy="4" r="3" fill="${ic.c}"/>` : ''))
    .join('')
  const x = shown.length * 36 + (more ? 4 : 0)
  return svg(
    W,
    32,
    `${body}${more ? `<text class="s" ${startText(W, x, 21, false)} font-family="${FONT}" font-size="12">+${more}</text>` : ''}
<text class="s" ${endText(W, W, 21)} font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">≈${fmtCost(t.cost)} · ${fmtTokens(t.tokens)} · ${fmtTime(t.time)}</text>`,
  )
}

// --- terminal drawing: the same rows in text.

const ctxBar = (pct: number, width: number): string => {
  const filled = Math.round((width * pct) / 100)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const STATUS_GLYPH: Record<string, string> = { running: '●', done: '✓', failed: '✗', planned: '◷' }

// The panel's cost counts up toward the real total in whole cents, redrawing every
// COUNT_MS while it is behind: one cent per redraw on a small jump, more on a big
// one so it catches up within about COUNT_CATCHUP_MS. Tokens ease by elapsed time.
// Module state: a reload simply starts the count from the current totals.
const COUNT_MS = 120
const COUNT_CATCHUP_MS = 1500
const shown = { cost: -1, tokens: -1, at: 0 }
const target = { cost: 0, tokens: 0 }
const isBehind = (): boolean => Math.abs(shown.cost - target.cost) > 0.004 || Math.abs(shown.tokens - target.tokens) > 400
// The tick keeps running for the count only while the panel is drawing it (a draw in the last 3 s).
const isCounting = (at: number): boolean => shown.cost >= 0 && at - shown.at < 3000 && isBehind()
// The fast redraw is for the cost alone: tokens ease for many seconds after a big request.
const isCostBehind = (): boolean => Math.abs(shown.cost - target.cost) > 0.004
const isCostCounting = (at: number): boolean => shown.cost >= 0 && at - shown.at < 3000 && isCostBehind()
// Eases by elapsed time, so two surfaces drawing the same tick move it once, not twice.
const easeTotals = (cost: number, tokens: number, isLive: boolean, at: number): { cost: number; tokens: number } => {
  target.cost = cost
  target.tokens = tokens
  const dt = at - shown.at
  // First draw, a total that went down (a new flow's state), or no work running: show it as is.
  if (!isLive || shown.cost < 0 || cost < shown.cost || tokens < shown.tokens) {
    shown.cost = cost
    shown.tokens = tokens
    shown.at = at
  } else if (dt > 0) {
    const shownC = Math.round(shown.cost * 100)
    const gapC = Math.round(cost * 100) - shownC
    const stepC = Math.max(1, Math.round(Math.min(dt, COUNT_MS) * Math.max(1 / COUNT_MS, gapC / COUNT_CATCHUP_MS)))
    shown.cost = stepC >= gapC ? cost : (shownC + stepC) / 100
    shown.tokens += (tokens - shown.tokens) * (1 - Math.pow(0.65, dt / 1000))
    if (Math.abs(tokens - shown.tokens) <= 400) shown.tokens = tokens
    shown.at = at
  }
  return { cost: shown.cost, tokens: Math.round(shown.tokens) }
}

// The fill's last drawn position, so a move glides from where the eye last saw it.
// Module state: after a reload the first draw simply shows the current position.
const glideMem = { key: '', ratio: -1, from: 0, at: 0, ms: GLIDE_MS }
// `ms` is how long a move that starts now takes.
const glideFor = (key: string, ratio: number, at: number, ms = GLIDE_MS): { from: number; elapsedMs: number; ms: number } | undefined => {
  if (glideMem.key !== key || glideMem.ratio < 0) {
    Object.assign(glideMem, { key, ratio, from: ratio, at: 0, ms })
    return undefined
  }
  if (ratio !== glideMem.ratio) {
    // Mid-slide, start from where the slide had got to.
    const t = Math.min(1, (at - glideMem.at) / glideMem.ms)
    const shownNow = glideMem.at ? glideMem.from + (glideMem.ratio - glideMem.from) * (1 - Math.pow(1 - t, 2)) : glideMem.ratio
    Object.assign(glideMem, { ratio, from: ratio > shownNow ? shownNow : ratio, at, ms })
  }
  const elapsedMs = at - glideMem.at
  return glideMem.at && elapsedMs < glideMem.ms && glideMem.from < ratio ? { from: glideMem.from, elapsedMs, ms: glideMem.ms } : undefined
}

// Seconds of main-session work before the bar shows by itself, so quick replies do not flash it.
const SHOW_AFTER_MS = 10_000

const turnElapsed = (t: Turn, at: number): number => Math.max(0, (t.isActive ? at : (t.endedAt ?? at)) - t.startedAt)

// Opens the agents pane, or closes it when it is up; true when it ends up open.
async function togglePane($: EngineInterface): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open({ id: PANE, title: tr().pane })
  return true
}

// The panel's Tokens and Time live in memory, so an app restart would zero them while
// Cost (the app's own total) carries on. Each chat's pair is kept in the store under its
// session id, which a resumed chat keeps, and read back at session start. Saves run one
// after another so an older value never lands last. The 200 most recent chats are kept.
const TOTALS_KEY = 'chatTotals'
const TOTALS_KEEP = 200
type SavedTotals = Record<string, { tokens: number; workMs: number; at: number }>
let savingTotals: Promise<void> = Promise.resolve()

const saveTotals = ($: EngineInterface): Promise<void> =>
  (savingTotals = savingTotals.then(async () => {
    try {
      const id = await $.session.id()
      const entry = { tokens: await read($, chatTokens), workMs: await read($, workMs), at: await $.clock.now() }
      const saved = { ...((await $.store.get(TOTALS_KEY)) ?? {}) } as SavedTotals
      // Delete first so this chat moves to the end, the most recent.
      delete saved[id]
      saved[id] = entry
      const ids = Object.keys(saved)
      for (const old of ids.slice(0, Math.max(0, ids.length - TOTALS_KEEP))) delete saved[old]
      await $.store.set(TOTALS_KEY, saved)
    } catch {
      // No store or no id: the totals stay in memory only.
    }
  }))

// A hot reload keeps the atoms, so the larger of memory and the store wins.
async function restoreTotals($: EngineInterface): Promise<void> {
  try {
    const id = await $.session.id()
    const entry = ((await $.store.get(TOTALS_KEY)) as SavedTotals | undefined)?.[id]
    if (!entry) return
    await update($, chatTokens, v => Math.max(v, Number(entry.tokens) || 0))
    await update($, workMs, v => Math.max(v, Number(entry.workMs) || 0))
  } catch {
    // Nothing saved for this chat: it counts from zero.
  }
}

// An open before any surface has attached is refused (`no-surface`), as at the start of a
// desktop session: it waits here, and `session.attach` opens it once one has.
let pendingOpen = ''

async function autoOpen($: EngineInterface, key: string): Promise<void> {
  const p = await read($, panel)
  if (p.autoOpenedFor === key) return
  const surfaces = await Promise.resolve($.session.surfaces()).catch(() => [])
  if (surfaces.length === 0) {
    pendingOpen = key
    return
  }
  pendingOpen = ''
  await update($, panel, prev => ({ ...prev, autoOpenedFor: key }))
  // Opening by itself is a convenience: a refusal leaves /agents-info to open it.
  void $.ui.open({ id: PANE, title: tr().pane }).catch(() => undefined)
}

const AGENTS_TITLE = 'Agents'
const WORKING = 'Working'
const TASKS_TITLE = 'Tasks'

type TaskItem = { status: string; label: string }

// Draws the main session's task list on the bar: done = completed, total = all.
// Leaves the bar alone while the model reports a flow through the progress tool.
async function showTasks($: EngineInterface, items: TaskItem[]): Promise<void> {
  await update($, flow, prev => {
    if (prev && !prev.isFinished && prev.source === 'tool' && !prev.isStale) return prev
    const total = Math.min(MAX_TASKS, items.length)
    if (!total) return prev && prev.source === 'tasks' ? null : prev
    const done = Math.min(total, items.filter(t => t.status === 'completed').length)
    const current = items.find(t => t.status === 'in_progress')?.label.trim()
    const keep = prev && !prev.isFinished && prev.source === 'tasks' ? prev.title : TASKS_TITLE
    const base = prev && !prev.isFinished ? { ...blank(), ...prev } : blank()
    const isFinished = done === total
    return {
      ...base,
      title: clip(isFinished ? TASKS_TITLE : current || keep, MAX_TITLE),
      total,
      done,
      phase: isFinished ? 'close' : 'delegate',
      isFinished,
      tasks: [],
      source: 'tasks',
      isStale: false,
    }
  })
  await syncAgents($, false)
}

// The bar's running count is read from the agents list, which each agent's own
// spawn and turn.complete keep: a background agent counts until it finishes, and
// a dismissed or replaced bar cannot drift. `create` starts an "Agents" bar when
// none is up (an agent starting); an agent finishing never brings one back.
async function syncAgents($: EngineInterface, create: boolean): Promise<void> {
  const running = (await read($, agents)).filter(a => a.status === 'running').length
  await update($, flow, prev => {
    const isLive = prev !== null && !prev.isFinished
    if (!isLive && !(create && running > 0)) return prev
    const base = isLive ? { ...blank(), ...prev } : { ...blank(), title: AGENTS_TITLE, source: 'agents' as const }
    const phase = running > 0 && base.phase === 'plan' ? 'delegate' : base.phase
    const isOwnDone = base.source === 'agents' && !base.total && running === 0
    return { ...base, running, phase: isOwnDone ? 'close' : phase, isFinished: isOwnDone || base.isFinished }
  })
}

// A notification names its task and how it ended: `<task-id>` and `<status>`.
const BG_NOTE = /<task-id>([^<]+)<\/task-id>[\s\S]*?<status>([^<]+)<\/status>/g
const bgStatus = (word: string): BgTask['status'] =>
  /fail|error/i.test(word) ? 'failed' : /kill|stop|cancel/i.test(word) ? 'killed' : 'completed'

async function finishBg($: EngineInterface, id: string, status: BgTask['status']): Promise<void> {
  const list = await read($, bgTasks)
  if (!list.some(b => b.id === id && b.status === 'running')) return
  const at = await $.clock.now()
  await update($, bgTasks, prev => prev.map(b => (b.id === id && b.status === 'running' ? { ...b, status, endedAt: at } : b)))
  await update($, now, () => at)
}

async function endBgTasks($: EngineInterface, text: string | undefined): Promise<void> {
  if (!text || !text.includes('<task-id>')) return
  for (const m of text.matchAll(BG_NOTE)) await finishBg($, m[1].trim(), bgStatus(m[2])).catch(() => undefined)
}

// The Compact chip: compacts the main conversation, as /compact does, then reads the
// context again (it has no fill until the next response). A session the desktop app runs
// is headless, where compaction only runs inside a turn: there the chip sends /compact as
// a run of the /compact command.
async function compactNow($: EngineInterface): Promise<void> {
  if (await read($, compacting)) return
  await update($, compacting, () => true)
  try {
    try {
      await $.session.compact()
    } catch {
      await $.command.run({ command: 'compact' })
    }
  } catch (err) {
    $.ui.toast(`${tr().compactFailed}: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    await update($, compacting, () => false).catch(() => undefined)
    try {
      const c = (await $.session.usage()).context
      await update($, ctxUse, () => ({ tokens: c.tokens, window: c.window, percent: c.percent }))
    } catch {
      // The next measurement brings it.
    }
  }
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    lang = await detectLang($, options.language)
    // The context bar and the chat's cost start from the status line's figures; session.measure keeps them current.
    try {
      const u = await $.session.usage()
      const c = u.context
      await update($, ctxUse, () => ({ tokens: c.tokens, window: c.window, percent: c.percent }))
      if (u.cost) {
        const usd = u.cost.usd
        await update($, chatCost, () => usd)
      }
    } catch {
      // No reading yet: the bar waits for the first measurement.
    }
    await restoreTotals($)
    await $.tool.register({
      name: 'progress',
      description:
        'Report progress on any multi-step job to the progress bar above the prompt and the agents panel, ' +
        'whether you do the steps yourself or hand them to subagents. ' +
        'Use it for every job of 3 or more steps, without being asked. ' +
        'Call it once the steps are known (title, total, tasks, phase "delegate"), each time a step is finished (done), ' +
        'when re-planning (tasks), and once at the end with finished: true. Fields left out keep their previous value. ' +
        'When a step goes to a subagent, use the step title as the Agent `description` so the panel matches them. ' +
        'Cheap and silent: it only draws the bar. Never lower a subagent\'s model or effort to fit the bar. ' +
        'For the main session only: a call from a subagent is ignored (subagents report with `step`).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short name of the overall task, a few words.' },
          total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
          done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
          phase: { type: 'string', enum: [...PHASES] },
          finished: { type: 'boolean', description: 'True once the flow is closed.' },
          tasks: {
            type: 'array',
            description:
              'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the panel can match runs to tasks.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
                tier: { type: 'string', enum: [...TIERS], description: 'Only for savvy-flow workers; leave out otherwise.' },
                after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
              },
              required: ['title'],
            },
          },
        },
      },
      // In the tool list from the start, so the main session reaches for it unprompted.
      isDeferred: false,
    })
    await $.tool.register({
      name: 'step',
      description:
        'For subagents: report progress on your own task to the agents panel. ' +
        'Right after reading the brief, call it with `total` (your plan in 3-8 steps) and `done: 0`; ' +
        'call it again as each step finishes. Cheap and silent: it only draws a bar.',
      inputSchema: {
        type: 'object',
        properties: {
          done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
          total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
          note: { type: 'string', description: 'The step in progress, a few words.' },
        },
        required: ['done'],
      },
      // In every agent's tool list, not behind ToolSearch: workers do not go looking for it.
      isDeferred: false,
    })
    await $.command.register({
      name: 'agents-info',
      description: 'Show or hide the panel of subagents: running, finished and planned, with model, context, cost and time',
    })

    // Ticks the running agents' clocks; quiet when nothing runs.
    $.clock.every(1000, () => {
      void (async () => {
        const list = await read($, agents)
        const t = await read($, turn)
        const at = await $.clock.now()
        const isBgRunning = (await read($, bgTasks)).some(b => b.status === 'running')
        if (!list.some(a => a.status === 'running') && !t?.isActive && !isBgRunning && !isCounting(at)) return
        await update($, now, () => at)
      })()
    })
    // While the cost is counting up, redraw often enough that each cent shows.
    $.clock.every(COUNT_MS, () => {
      void (async () => {
        const at = await $.clock.now()
        if (isCostCounting(at)) await update($, now, () => at)
      })()
    })
    // `always`: the panel opens with each session. Once per session, so a reload
    // or a closed panel does not bring it back by itself.
    if (options.autoOpen === 'always') await autoOpen($, 'session')
    return started
  })

  on('session.attach', async ($, e, next) => {
    const joined = await next(e)
    if (pendingOpen) await autoOpen($, pendingOpen).catch(() => undefined)
    return joined
  })

  on('command.run', { command: 'agents-info' }, async ($, e) => {
    // `/agents-info open` opens the panel, or brings it forward from behind another tab, without toggling it.
    if ((e.args ?? '').trim() === 'open') {
      const at = await $.clock.now()
      await update($, now, () => at)
      await $.ui.open({ id: PANE, title: tr().pane })
      return { text: tr().opened }
    }
    const isOpen = await togglePane($)
    return { text: isOpen ? tr().opened : tr().closed }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    // The flow is the main session's: a call from a worker's loop carries its agentId
    // and changes nothing, or any subagent could rename, finish or reset the flow.
    if (e.agentId) return { result: 'ignored: only the main session reports the flow' }
    const input = e as unknown as ProgressInput
    const prev = await read($, flow)
    if (isNewFlow(prev, input) && input.title !== undefined) {
      // A new flow starts with a clean list; agents still running stay. The panel's
      // totals cover the whole chat and go on.
      await update($, agents, list => list.filter(a => a.status === 'running'))
    }
    // The model's own report outranks the task-list and agent counts from here on.
    await update($, flow, p => ({ ...merge(p, input), source: 'tool' as const, isStale: false }))
    await syncAgents($, false)
    const next = await read($, flow)
    if (next && input.tasks?.length) await autoOpen($, next.title)
    return { result: `ok: ${label(next ?? blank())}` }
  })

  // A worker's own progress: the call runs in the worker's loop, so agentId names it.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = e as unknown as { done?: number; total?: number; note?: string }
    const agentId = e.agentId
    if (!agentId) return { result: 'ignored: only subagents report steps' }
    let matched = false
    await update($, agents, list =>
      list.map(a => {
        if (a.agentId !== agentId) return a
        matched = true
        const total = Math.max(0, Math.round(input.total ?? a.stepTotal ?? 0))
        const done = Math.max(0, Math.round(input.done ?? a.stepDone ?? 0))
        return { ...a, stepTotal: total, stepDone: total ? Math.min(total, done) : done, stepNote: input.note?.trim() || undefined }
      }),
    )
    return { result: matched ? 'ok' : `ignored: no panel row for agent ${agentId}` }
  })

  // The main session's turn: the bar shows work by itself, with no report needed.
  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      const at = await $.clock.now()
      // A prompt clears the last turn, so a turn left here began without one (a notification, a
      // continuation): if the person closed the bar, it stays closed.
      // What the session had spent so far: the bar's reply cost counts from here. An
      // estimate a stopped request left behind goes too.
      await update($, stepCost, () => 0).catch(() => undefined)
      const spent = await read($, spend)
      await update($, turn, prev => ({
        id: e.turnId,
        startedAt: at,
        steps: 0,
        lastStepAt: 0,
        isActive: true,
        isHidden: prev?.isHidden === true,
        costAtStart: spent,
      }))
      await update($, act, () => ({ cur: 'thinker', since: at, idleAt: at })).catch(() => undefined)
      await update($, now, () => at)
    }
    return next(e)
  })

  // Every tool call the main session finishes is a step on the bar.
  on('tool.call', async ($, e, next) => {
    // The bar's own report tools are bookkeeping, not work.
    const isOwn = String(e.tool).startsWith('mcp__savvy-progress__')
    const doing = isOwn ? undefined : activityOf(String(e.tool), e as unknown as Record<string, unknown>)
    const dress = async (step: (prev: Activity | null | undefined, at: number) => Activity | null | undefined) => {
      const at = await $.clock.now()
      if (e.agentId) {
        const id = e.agentId
        await update($, agents, list => list.map(a => (a.agentId === id ? { ...a, activity: step(a.activity, at) ?? undefined } : a)))
      } else {
        await update($, act, prev => step(prev, at) ?? null)
      }
    }
    // Costumes are decoration: a failure there never touches the tool call or the step count.
    if (doing) await dress((prev, at) => startActivity(prev, doing, at)).catch(() => undefined)
    const ran = await next(e)
    if (doing) await dress(endActivity).catch(() => undefined)
    // A command sent to the background joins the panel's list until its notification ends it.
    // The main session's only: a helper's notifications go to the helper.
    const bgResult = ran.result as { backgroundTaskId?: unknown; backgroundEndsWithFinalResponse?: boolean } | undefined
    const bgId =
      !e.agentId && String(e.tool) === 'Bash' && ran.deny === undefined && !bgResult?.backgroundEndsWithFinalResponse ? bgResult?.backgroundTaskId : undefined
    if (typeof bgId === 'string' && bgId) {
      const input = e as unknown as { description?: string; command?: string }
      const at = await Promise.resolve($.clock.now()).catch(() => 0)
      const task: BgTask = { id: bgId, label: clipLabel(input.description || labelOf('Bash', e as unknown as Record<string, unknown>) || 'Command', 80), startedAt: at, status: 'running' }
      await update($, bgTasks, list => [...list.filter(b => b.id !== bgId), task].slice(-MAX_BG)).catch(() => undefined)
      await update($, now, () => at).catch(() => undefined)
    }
    if (e.agentId || ran.deny !== undefined || isOwn) return ran
    const at = await $.clock.now()
    await update($, turn, t => (t && t.isActive ? { ...t, steps: t.steps + 1, lastStepAt: at } : t))
    return ran
  })

  // Claude's own task list in the main session: TodoWrite, or TaskCreate/TaskUpdate.
  // It drives the bar unless the model reports through the progress tool.
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId || ran.deny !== undefined || ran.isError) return ran
    const todos = (e as unknown as { todos?: { status?: string; activeForm?: string; content?: string }[] }).todos ?? []
    await showTasks(
      $,
      todos.map(t => ({ status: t.status ?? 'pending', label: t.activeForm || t.content || '' })),
    )
    return ran
  })

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId || ran.deny !== undefined || ran.isError) return ran
    const made = (ran.result as { task?: { id?: string; subject?: string } } | undefined)?.task
    const input = e as unknown as { subject?: string; activeForm?: string }
    if (!made?.id) return ran
    const list = await update($, taskList, prev => ({
      ...prev,
      [made.id as string]: { status: 'pending', label: input.activeForm || made.subject || input.subject || '' },
    }))
    await showTasks($, Object.values(list ?? {}))
    return ran
  })

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    // TaskUpdate reports a bad id as a plain result with success: false.
    if ((ran.result as { success?: boolean } | undefined)?.success === false) return ran
    const input = e as unknown as { taskId?: string; status?: string; activeForm?: string; subject?: string }
    const id = input.taskId
    if (!id) return ran
    const before = await read($, taskList)
    // A subagent or teammate may move a task the main session made, never add one.
    if (e.agentId && !before[id]) return ran
    const list = await update($, taskList, prev => {
      const known = prev[id]
      if (input.status === 'deleted') {
        const { [id]: _gone, ...rest } = prev
        return rest
      }
      if (!known) return prev
      return {
        ...prev,
        [id]: {
          status: input.status ?? known?.status ?? 'pending',
          label: input.activeForm || input.subject || known?.label || '',
        },
      }
    })
    await showTasks($, Object.values(list ?? {}))
    return ran
  })

  // A background task's notification can also arrive as a delivery of its own.
  on('session.receive', async ($, e, next) => {
    if (!e.agentId) await endBgTasks($, e.text).catch(() => undefined)
    return next(e)
  })

  // Stopping a background task ends its row.
  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    const input = e as unknown as { task_id?: string; shell_id?: string }
    const id = input.task_id ?? input.shell_id
    if (id) await finishBg($, id, 'killed').catch(() => undefined)
    return ran
  })

  // The context window's fill, as the status line has it, for the panel.
  on('session.measure', async ($, e, next) => {
    if (e.cost) {
      const usd = e.cost.usd
      await update($, chatCost, () => usd).catch(() => undefined)
    }
    if (e.changed.includes('context')) {
      const c = e.context
      await update($, ctxUse, () => ({ tokens: c.tokens, window: c.window, percent: c.percent })).catch(() => undefined)
    }
    return next(e)
  })

  // A finished bar stays up until the next prompt, then clears. An unfinished
  // tool or task bar that got no update since the last prompt is marked stale
  // (the task list may take over), and clears at the prompt after that.
  // The task list itself is only wiped once every task in it is complete.
  on('prompt.submit', async ($, e, next) => {
    await endBgTasks($, e.text).catch(() => undefined)
    await update($, turn, t => (t && !t.isActive ? null : t))
    const f = await read($, flow)
    if (f?.isFinished) {
      await update($, flow, () => null)
      if (f.source === 'tasks') await update($, taskList, () => ({}))
    } else if (f && f.source !== 'agents') {
      await update($, flow, p => (!p || p.isFinished ? p : p.isStale ? null : { ...p, isStale: true }))
    }
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    // Every new subagent is asked to report its own steps. Only the brief's text
    // changes: model, effort and every other field pass through as they came.
    // A resume is left alone (the engine ignores a rewrite there).
    const resumed = (e as { resume?: { agentId: string } }).resume
    const isFull = e.subagentType.startsWith('savvy-') || FULL_TOOL_TYPES.has(e.subagentType) || (e as { fork?: boolean }).fork === true
    const brief = isFull ? STEP_BRIEF : STEP_BRIEF_SOFT
    const isUnbriefed = !resumed && !e.prompt.includes(STEP_TOOL)
    const started = await next(isUnbriefed ? { ...e, prompt: e.prompt + brief } : e)
    if (started.deny !== undefined) return started

    const at = await $.clock.now()
    const resumedId = resumed?.agentId ?? (started.agentId && (await read($, agents)).some(a => a.agentId === started.agentId) ? started.agentId : undefined)
    if (resumedId) {
      // The same agent again: its row goes back to running and keeps its totals.
      await update($, agents, list => list.map(a => (a.agentId === resumedId ? { ...a, status: 'running', endedAt: undefined } : a)))
      await update($, now, () => at)
      await syncAgents($, true)
      return started
    }
    await update($, agents, list => {
      const round = 1 + list.filter(a => norm(a.description) === norm(e.description) && e.description).length
      const run: AgentRun = {
        id: started.agentId ?? e.tool_use_id,
        agentId: started.agentId,
        type: e.subagentType,
        description: e.description,
        model: started.model,
        status: 'running',
        startedAt: at,
        contextTokens: 0,
        contextMax: windowOf(started.model),
        tokens: 0,
        costUsd: 0,
        steps: 0,
        round,
      }
      return [...list.filter(a => a.id !== run.id), run].slice(-200)
    })
    await update($, now, () => at)
    await syncAgents($, true)
    if (e.subagentType.startsWith('savvy-')) {
      const f = await read($, flow)
      await autoOpen($, f && !f.isFinished ? f.title : 'savvy-flow')
    } else if (options.autoOpen === 'any') {
      await autoOpen($, 'any-agent')
    }
    return started
  })

  // Each model request of a subagent: live context, tokens and cost.
  on('turn.step', async function* ($, e, next) {
    let result: Awaited<ReturnType<typeof next>['result']>
    if (e.agentId) result = yield* next(e)
    else {
      // While the main response streams, the bar's reply cost counts an estimate: the
      // last request's prompt, plus about a token per 4 characters streamed so far. The
      // real cost replaces it when the response ends. Every chunk passes on as it came.
      const stream = next(e)
      let chars = 0
      let reported = 0
      const estimate = (n: number) =>
        lastPromptUsd + costOf(e.model, { input_tokens: 0, output_tokens: n / 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, true)
      await update($, stepCost, () => estimate(0)).catch(() => undefined)
      try {
        for await (const chunk of stream) {
          yield chunk
          const c = chunk as { kind?: string; text?: string; json?: string }
          chars += c.kind === 'text' || c.kind === 'thinking' ? (c.text ?? '').length : c.kind === 'input' ? (c.json ?? '').length : 0
          if (chars - reported >= ESTIMATE_EVERY_CHARS) {
            reported = chars
            await update($, stepCost, () => estimate(chars)).catch(() => undefined)
          }
        }
        result = await stream.result
      } catch (err) {
        // A stopped or failed request leaves no estimate behind.
        await update($, stepCost, () => 0).catch(() => undefined)
        throw err
      }
    }
    const agentId = e.agentId
    const usage = result.usage
    if (!usage) {
      if (!agentId) await update($, stepCost, () => 0).catch(() => undefined)
      return result
    }
    if (!agentId) {
      const model = usage.model || e.model
      // The estimate goes before the real cost lands, so the two never count twice.
      await update($, stepCost, () => 0)
      await update($, spend, v => v + costOf(model, usage, true))
      await update($, chatTokens, v => v + tokensOf(usage))
      void saveTotals($)
      lastPromptUsd = promptEstimateUsd(model, usage)
      return result
    }

    const model = usage.model || e.model
    await update($, spend, v => v + costOf(model, usage, true))
    await update($, chatTokens, v => v + tokensOf(usage))
    void saveTotals($)
    await update($, agents, list =>
      list.map((a): AgentRun =>
        a.agentId !== agentId
          ? a
          : {
              ...a,
              model,
              effort: typeof e.effort === 'string' ? e.effort : a.effort,
              status: 'running',
              endedAt: undefined,
              contextTokens:
                (usage.input_tokens || 0) +
                (usage.cache_read_input_tokens || 0) +
                (usage.cache_creation_input_tokens || 0) +
                (usage.output_tokens || 0),
              contextMax: windowOf(model),
              tokens:
                a.tokens +
                (usage.input_tokens || 0) +
                (usage.output_tokens || 0) +
                (usage.cache_read_input_tokens || 0) +
                (usage.cache_creation_input_tokens || 0),
              costUsd: a.costUsd + costOf(model, usage, true),
              steps: a.steps + 1,
            },
      ),
    )
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId) {
      const at = await $.clock.now()
      // A run whose steps went unseen adds its turn's own sum to the session's spend.
      const unseen = (await read($, agents)).find(a => a.agentId === agentId && a.steps === 0)
      if (unseen && e.usage) {
        await update($, spend, v => v + costOf(e.usage?.model || unseen.model, e.usage as Usage, false)).catch(() => undefined)
        await update($, chatTokens, v => v + tokensOf(e.usage as Usage)).catch(() => undefined)
        void saveTotals($)
      }
      await update($, agents, list =>
        list.map((a): AgentRun => {
          if (a.agentId !== agentId) return a
          // A run whose steps went unseen still gets the turn's own sum.
          const fallback = a.steps === 0 && e.usage
          return {
            ...a,
            status: e.reason === 'answer' ? 'done' : 'failed',
            endedAt: at,
            ...(fallback && e.usage
              ? {
                  model: e.usage.model || a.model,
                  tokens:
                    e.usage.input_tokens +
                    e.usage.output_tokens +
                    e.usage.cache_read_input_tokens +
                    e.usage.cache_creation_input_tokens,
                  costUsd: costOf(e.usage.model || a.model, e.usage, false),
                }
              : {}),
          }
        }),
      )
      await update($, now, () => at)
      await syncAgents($, false)
    } else {
      const at = await $.clock.now()
      // Only an answered turn ends green; a stopped, refused or failed one simply goes away.
      // The turn's cost is fixed here: helpers still running afterwards count toward the next reply.
      const spent = await read($, spend)
      // Every turn's time counts toward the chat's, stopped ones too.
      const ended = await read($, turn)
      if (ended?.isActive) {
        await update($, workMs, v => v + turnElapsed(ended, at))
        void saveTotals($)
      }
      await update($, turn, t =>
        t && t.isActive
          ? e.reason === 'answer'
            ? { ...t, isActive: false, endedAt: at, costFinal: Math.max(0, spent - (t.costAtStart ?? spent)) }
            : null
          : t,
      )
      await update($, now, () => at)
      // The main turn ended: a reported flow whose steps are all done counts as
      // finished even if the model left out finished: true.
      await update($, flow, p =>
        p && !p.isFinished && p.source === 'tool' && p.total > 0 && p.done >= p.total
          ? { ...p, isFinished: true, phase: 'close' }
          : p,
      )
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = tr()
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await read($, agents)
    const f = await read($, flow)
    const p: Panel = await read($, panel)
    const at = Math.max(await read($, now), ...list.map(a => a.startedAt), 0)
    // Rolls are timed on the live clock: `at` stops while nothing runs, and a redraw then must not replay a roll.
    const rollNow = await Promise.resolve($.clock.now()).catch(() => at)

    const running = list.filter(a => a.status === 'running').reverse()
    const finished = list.filter(a => a.status !== 'running').reverse()
    const planned = plannedOf(f, list)
    const ct = await read($, chatTokens)
    const cc = await read($, chatCost)
    const spentAll = await read($, spend)
    const worked = await read($, workMs)
    const tn = await read($, turn)
    const ctx = await read($, ctxUse)
    const isCompacting = await read($, compacting)
    const chip = ctx ? chipColors(ctxPercent(ctx)) : undefined
    const compactLabel = isCompacting ? s.compacting : s.compact
    // A tinted, rounded Box around a plain Button: the desktop draws a Box's background and
    // round border, and ignores a Text background inside a Button.
    const compactChip = chip ? (
      <Box backgroundColor={chip.bg} borderStyle="round" borderColor={chip.border} paddingX={1}>
        <Button key="savvy-compact" label={compactLabel} plain onPress={() => void compactNow($)} />
      </Box>
    ) : null
    const bg = await read($, bgTasks)
    const bgRunning = bg.filter(b => b.status === 'running').reverse()
    const bgDone = bg.length - bgRunning.length
    const base = totals(list, at)
    const isLive = running.length > 0 || tn?.isActive === true
    const eased = easeTotals(cc ?? spentAll, ct, isLive, at)
    const t = { ...base, ...eased, time: worked + (tn?.isActive ? turnElapsed(tn, at) : 0) }
    // The pane's title says "Agents"; inside, only the flow's own name.
    const title = f && !f.isFinished ? f.title : ''

    const toggleCompact = (
      <Button
        key="compact"
        label={p.isCompact ? s.expand : s.collapse}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isCompact: !prev.isCompact }))}
      />
    )
    const toggleDone = (
      <Button
        key="done"
        label={`${p.isDoneCollapsed ? (isRtl() ? '◂' : '▸') : '▾'} ${s.finished} · ${finished.length}`}
        plain
        onPress={() => update($, panel, prev => ({ ...prev, isDoneCollapsed: !prev.isDoneCollapsed }))}
      />
    )
    const isEmpty = list.length === 0 && planned.length === 0
    const summary = `≈${fmtCost(t.cost)}, ${fmtTokens(t.tokens)} ${s.tokensWord}, ${fmtTime(t.time)}`

    if (e.surface === 'desktop' && 'Svg' in ui) {
      const { Svg } = ui
      const W = Math.max(240, Math.min(900, (e.props.bodyColumns || 40) * 8 - 8))
      const section = (key: string, text: string) => (
        <Text key={key} dimColor>
          {text}
        </Text>
      )

      // In Hebrew the column hugs the right edge: section heads and buttons right-aligned.
      const align = isRtl() ? 'flex-end' : undefined
      if (p.isCompact) {
        return (
          <Box flexDirection="column" gap={1} alignItems={align}>
            <Svg source={compactSvg(W, list, planned, t, at)} alt={`${list.length} ${s.agentsCount}, ${summary}`} width={W} height={32} />
            {toggleCompact}
          </Box>
        )
      }
      const shownDone = p.isDoneCollapsed ? 0 : finished.length
      const bgLines = bg.length > 0 ? 1 + (bgDone > 0 ? 1 : 0) : 0
      const lines = 1 + bgLines + (isEmpty ? 1 : 0) + (running.length > 0 ? 1 : 0) + (finished.length > 0 ? 1 : 0) + (planned.length > 0 ? 1 : 0)
      const gridH =
        headerHeight(title) + (ctx ? CTX_H : 0) + (compactChip ? CHIP_H : 0) + lines * LINE_H + bgRunning.length * BG_H + (running.length + shownDone) * 66 + planned.length * 46
      return (
        <Box flexDirection="column">
          {/* The grid sizes the pane; the content is placed over it, as an
              absolute Box paints over the siblings before it. */}
          {gridTiles(gridH).map((tileH, i) => (
            <Svg key={`grid-${i}`} source={gridSvg(W, tileH)} alt="dotted grid" width={W} height={tileH} />
          ))}
          <Box flexDirection="column" position="absolute" top={0} left={0} right={0} alignItems={align}>
            <Svg source={headerSvg(W, title, t, rollNow)} alt={title ? `${title}: ${summary}` : summary} width={W} height={headerHeight(title)} />
            {ctx && <Svg source={contextSvg(W, ctx)} alt={`${s.context} ${ctxPercent(ctx)}%`} width={W} height={CTX_H} />}
            {compactChip && (
              <Box flexDirection="row" justifyContent={isRtl() ? 'flex-start' : 'flex-end'} width="100%">
                {compactChip}
              </Box>
            )}
            {toggleCompact}
            {bg.length > 0 && section('h-bg', `${s.background} · ${bgRunning.length}`)}
            {bgRunning.map(b => (
              <Svg key={`bg-${b.id}`} source={bgSvg(W, b, at)} alt={`${b.label}: ${s.isRunning}`} width={W} height={BG_H} />
            ))}
            {bgDone > 0 && section('h-bg-done', `✓ ${bgDone} ${s.bgFinished}`)}
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && section('h-run', `${s.running} · ${running.length}`)}
            {running.map(a => (
              <Svg key={a.id} source={agentSvg(W, a, at)} alt={`${a.description}: ${modelName(a.model)}, ${s.isRunning}`} width={W} height={66} />
            ))}
            {finished.length > 0 && toggleDone}
            {!p.isDoneCollapsed &&
              finished.map(a => (
                <Svg key={a.id} source={agentSvg(W, a, at)} alt={`${a.description}: ${modelName(a.model)}, ${s.isFinished}`} width={W} height={66} />
              ))}
            {planned.length > 0 && section('h-plan', `${s.planned} · ${planned.length}`)}
            {planned.map(pl => (
              <Svg key={`plan-${pl.n}`} source={plannedSvg(W, pl)} alt={`${pl.n}. ${pl.title}: ${s.isPlanned}`} width={W} height={46} />
            ))}
          </Box>
        </Box>
      )
    }

    // Terminal: the same content in text rows.
    const cols = Math.max(24, e.props.bodyColumns || 40)
    const barW = Math.max(6, Math.min(20, cols - 34))
    const row = (a: AgentRun) => {
      const tier = tierOf(a.type)
      const color = colorOf(tier)
      const ctx = ctxOf(a)
      const progress = progressOf(a)
      const model = runModel(a)
      const steps = a.stepTotal ? `${a.stepDone ?? 0}/${a.stepTotal}${a.stepNote ? ' ' + a.stepNote : ''} · ` : ''
      return (
        <Box key={a.id} flexDirection="column" marginBottom={1}>
          <Box flexDirection="row" gap={1}>
            <Text color={color}>▣</Text>
            <Text bold wrap="truncate-end">
              {a.description || a.type}
            </Text>
            <Text color={a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : color}>{STATUS_GLYPH[a.status]}</Text>
          </Box>
          <Text dimColor wrap="truncate-end">
            {'  '}
            {tier === 'other' ? a.type : tierWord(tier)} · {model}
            {a.round > 1 ? ` · ${s.round} ${a.round}` : ''}
          </Text>
          <Text wrap="truncate-end">
            {'  '}
            {progress === null ? <Text dimColor>{ctxBar(ctx, barW)}</Text> : <Text color={color}>{ctxBar(progress * 100, barW)}</Text>}
            <Text dimColor>
              {' '}
              {steps}{s.ctx} {ctx}% · {fmtTokens(a.contextTokens)} ≈{fmtCost(a.costUsd)} {fmtTime(elapsed(a, at))}
            </Text>
          </Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold wrap="truncate-end">
            {title}
          </Text>
          {toggleCompact}
        </Box>
        <Text dimColor>
          ≈{fmtCost(t.cost)} · {fmtTokens(t.tokens)} {s.tokensWord} · {fmtTime(t.time)}
        </Text>
        {ctx && (
          <Text wrap="truncate-end">
            <Text dimColor>{s.context} </Text>
            <Text color={ctxColor(ctxPercent(ctx))}>{ctxBar(ctxPercent(ctx), barW)}</Text>
            <Text dimColor> {ctxPercent(ctx)}%</Text>
          </Text>
        )}
        {compactChip}
        {bg.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>
              {s.background} · {bgRunning.length}
            </Text>
            {bgRunning.map(b => (
              <Text key={`bg-${b.id}`} wrap="truncate-end">
                {'  '}● {b.label} <Text dimColor>{fmtTime(Math.max(at, b.startedAt) - b.startedAt)}</Text>
              </Text>
            ))}
            {bgDone > 0 && (
              <Text dimColor>
                {'  '}✓ {bgDone} {s.bgFinished}
              </Text>
            )}
          </Box>
        )}
        {p.isCompact ? (
          <Text wrap="truncate-end">
            {[...running, ...finished].map(a => (
              <Text key={a.id} color={colorOf(tierOf(a.type))}>
                {STATUS_GLYPH[a.status]}{' '}
              </Text>
            ))}
            {planned.map(pl => (
              <Text key={`plan-${pl.n}`} dimColor>
                ◷{' '}
              </Text>
            ))}
          </Text>
        ) : (
          <Box flexDirection="column" marginTop={1}>
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && <Text dimColor>{s.running} · {running.length}</Text>}
            {running.map(row)}
            {finished.length > 0 && toggleDone}
            {!p.isDoneCollapsed && finished.map(row)}
            {planned.length > 0 && <Text dimColor>{s.planned} · {planned.length}</Text>}
            {planned.map(pl => {
              const tier = pl.tier in TIER_COLOR ? pl.tier : 'other'
              return (
                <Box key={`plan-${pl.n}`} flexDirection="column" marginBottom={1}>
                  <Text dimColor wrap="truncate-end">
                    <Text color={colorOf(tier)}>▢</Text> {pl.n}. {pl.title} ◷
                  </Text>
                  <Text dimColor wrap="truncate-end">
                    {'  '}
                    {tierWord(tier)} · {tierModel(tier)}
                    {pl.after.length ? ` · ${s.after} ${pl.after.join(', ')}` : ''}
                  </Text>
                </Box>
              )
            })}
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const f = await read($, flow)
    const t = await read($, turn)
    if (f === null && (t === null || t.isHidden)) return next(e)
    const at = await read($, now)
    const list = await read($, agents)
    const running = list.filter(a => a.status === 'running')
    // An unreported turn shows once it has run for a while; a closed one stays closed.
    const isTurnShown = t !== null && !t.isHidden && turnElapsed(t, at) >= SHOW_AFTER_MS
    if (f === null && !isTurnShown) return next(e)

    // Draw this row with the other mods' bands beneath it. Claude Code's own placeholder ({ type: 'engine' }) is
    // never nested: the desktop drops a band that nests it.
    const drawn = await Promise.resolve(next(e)).catch(() => null)
    const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null

    const s = tr()
    const isDone = f ? f.isFinished : t !== null && !t.isActive
    const isWorking = !isDone && (t?.isActive === true || running.length > 0)
    const mode: BarView['mode'] = isDone ? 'done' : f && f.total > 0 ? 'pull' : 'bricks'
    const time = t ? fmtTime(turnElapsed(t, at)) : fmtTime(totals(list, at).time)
    const steps = t?.steps ?? 0
    const r = f ? ratio(f) : isDone ? 1 : 0
    const helpers = running.map(a => runCostume(a, at))
    const crewShown = helpers.slice(0, 4)
    const title = f ? f.title : isDone ? s.done : WORKING
    const status =
      mode === 'done'
        ? `${s.done} · ${time} · 100%`
        : mode === 'pull' && f
          ? `${label(f)} · ${time} · ${Math.round(r * 100)}%`
          : `${steps} ${steps === 1 ? 'step' : 'steps'}${running.length ? ` · ${running.length} ${s.busy}` : ''} · ${time}`
    // The glide needs the moment of the draw; the last tick will do when the clock can't be read.
    const clockNow = await Promise.resolve($.clock.now()).catch(() => at)
    const statusShort = (): string[] =>
      mode === 'done'
        ? [`${s.done} · ${time}`, s.done]
        : mode === 'pull' && f
          ? [`${label(f)} · ${time}`, label(f)]
          : [`${steps} ${steps === 1 ? 'step' : 'steps'} · ${time}`, `${steps}`]
    // What this reply has cost so far: the session's spend since the turn began, plus the
    // estimate of a main request still streaming. Counted up while the turn runs; a finished
    // turn shows its real cost.
    let reply: ReplyCount | undefined
    if (t && t.costAtStart !== undefined) {
      if (t.isActive) {
        const cents = ((await read($, spend)) - t.costAtStart + (await read($, stepCost))) * 100
        reply = countReply(t.id, cents, clockNow)
      } else if (t.costFinal !== undefined) reply = settleReply(t.id, t.costFinal * 100, clockNow)
    }
    const replyText = reply ? replyLabel(reply.to) : ''
    // Bricks record how far they reached, so the finish crawls on from there.
    const glideKey = f ? `flow:${f.title}` : `turn:${t?.id ?? ''}`
    const glide =
      mode === 'bricks' ? void glideFor(glideKey, brickMem.ratio, clockNow) : glideFor(glideKey, r, clockNow, mode === 'done' ? CRAWL_MS : GLIDE_MS)
    // The finish's %: from where the fill was to 100, on the fill's own curve.
    let pctRun: BarView['pctRun']
    if (mode === 'done' && glide && glide.elapsedMs < glide.ms) {
      const from = Math.round(glide.from * 100)
      const n = Math.max(1, Math.min(40, 100 - from))
      pctRun = {
        values: Array.from({ length: n + 1 }, (_, k) => `${Math.round(from + (100 - from) * glideEase(k / n))}%`.padStart(4, '\u2007')),
        stepMs: glide.ms / n,
        elapsedMs: glide.elapsedMs,
      }
    }
    const view: BarView = {
      cost: reply ? { svg: countingSvg(reply, clockNow, isRtl()), w: textWidth(replyText, REPLY_SIZE) + 4 } : undefined,
      lead: isDone ? 'other' : isWorking ? (shownCostume(await read($, act), at) ?? 'other') : 'other',
      glide,
      pctRun,
      mode,
      title,
      status,
      ratio: r,
      steps,
      freshMs: t !== null && t.lastStepAt > 0 && clockNow - t.lastStepAt < SET_MS ? clockNow - t.lastStepAt : undefined,
      sinceStepMs: t !== null && t.lastStepAt > 0 ? clockNow - t.lastStepAt : undefined,
      statusShort: statusShort(),
      crew: crewShown,
      more: helpers.length - crewShown.length,
      isWorking,
    }

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const crew = list.length + plannedOf(f, list).length
    const crewButton = crew > 0 ? <Button key="savvy-agents" label={`×${crew}`} plain onPress={() => void togglePane($)} /> : null
    const dismiss = (
      <Button
        key="savvy-dismiss"
        label="✕"
        plain
        role="dismiss"
        onPress={async () => {
          await update($, flow, () => null)
          await update($, turn, p => (p ? { ...p, isHidden: true } : p))
        }}
      />
    )

    // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      // About 8 CSS px per reported column; the rest is the count, the dismiss
      // and their gaps. No floor above the slot: a row wider than it would wrap.
      const width = Math.max(220, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 96))
      const bar = barSvg(view, width)
      return (
        <Box flexDirection="column">
          <Box flexDirection={isRtl() ? 'row-reverse' : 'row'} alignItems="center" gap={1}>
            <Svg source={bar} alt={`${title}: ${status}${replyText ? `, ${replyText}` : ''}`} width={width} height={BAR_ROW_H} />
            {crewButton}
            {dismiss}
          </Box>
          {below}
        </Box>
      )
    }

    const cols = e.props.bodyColumns
    const titleW = Math.max(8, Math.min(30, title.length + 2, Math.floor(cols / 3)))
    // Gaps, the crab glyphs, the ×N and ✕ buttons: what the row needs besides the title, track and status.
    const fixed = 2 * 5 + (1 + Math.min(4, running.length)) + 10
    // The terminal has no crab to ride beside: the reply cost leads the status instead.
    const withCost = (st: string) => (replyText ? `${replyText} · ${st}` : st)
    const statusT =
      [status, ...statusShort()].map(withCost).find(st => cols - titleW - fixed - st.length >= 6) ?? statusShort().slice(-1)[0] ?? ''
    const width = Math.max(4, Math.min(40, cols - titleW - fixed - statusT.length))
    const color = isDone ? DONE : ACCENT
    const track =
      mode === 'bricks'
        ? '▪'.repeat(Math.min(steps, width)) + '·'.repeat(Math.max(0, width - Math.min(steps, width)))
        : '█'.repeat(Math.round(width * r)) + '░'.repeat(Math.max(0, width - Math.round(width * r)))
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={2}>
          <Box width={titleW} flexShrink={0}>
            <Text color={color}>● </Text>
            <Text wrap="truncate-end">{title}</Text>
          </Box>
          <Text color={color}>{track}</Text>
          <Text color={CLAY}>{'▣'.repeat(1 + Math.min(4, running.length))}</Text>
          <Text dimColor>{statusT}</Text>
          {crewButton}
          {dismiss}
        </Box>
        {below}
      </Box>
    )
  })
}
