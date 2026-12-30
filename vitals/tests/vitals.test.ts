import { expect, mock, test } from 'claude-code/testing'

import type { RenderElement } from 'claude-code'

import type { Sample } from '../types'
import { parseDisk, usage } from '../hooks/usage'
import { assess } from '../hooks/health'

const GB = 1024 ** 3
const sample: Sample = {
  at: 1, cores: 8, cpu: 100, cpuReadings: [100], load1: 4, load5: 3.5, memTotal: 24 * GB, swapUsed: 5 * GB, memUsed: 18 * GB, pressure: 1, heat: 1, batteryC: 34.2,
  diskTotal: 2000 * GB, diskFree: 400 * GB,
  byCpu: [{ name: 'iOS Simulator', cpu: 300, mem: GB, top: 'TheFates' }],
  byMem: [{ name: 'Xcode', cpu: 40, mem: 2 * GB, top: 'swift-frontend' }],
  stuck: [{ pid: 9, name: 'BTLEServer', cpu: 98, seconds: 600000 }],
  sims: [{ id: 'u', name: 'iPhone 17', cpu: 90, mem: GB, seconds: 9000 }],
  dormant: [{ id: 's', name: 'Old chat', cpu: 0, mem: GB, seconds: 9000 }],
}

for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
  for (const isStale of [false, true]) test(`${isStale ? 'an old reading is never shown as current' : 'the meters draw'}: the pane and the band draw on ${surface}, and the button asks Claude`, async ($, on) => {
    on('state.get', () => ({
      value: { value: { shape: 'shown-2', value: { sample, isAlerting: true, isStale } }, version: 1 },
    }))
    const asked: string[] = []
    on('prompt.submit', (_, e) => {
      asked.push(e.text)
      return { text: e.text }
    })

    const pane = await $.ui.mount({
      plugin: 'vitals', surface, component: 'Pane', requestId: 'vitals',
      props: { title: 'Vitals', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
    })
    const drawn = JSON.stringify(await pane.drawn())
    // A press on words outside a button starts a selection, and near an edge the browser then scrolls the panel along.
    // The lines shown only while something is pointed at cannot stand in one.
    const loose: string[] = []
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (node === null || typeof node !== 'object') return
      const { type, props } = node as { type?: string; props?: { display?: string } }
      if (type === 'Button' || props?.display === 'none') return
      if (type === 'Text' || type === 'Svg') loose.push(JSON.stringify(node).slice(0, 160))
      Object.values(node).forEach(walk)
    }
    walk(JSON.parse(drawn))
    if (surface === 'desktop') expect(loose).toEqual([])
    // Elsewhere a button shows its label alone, so the pictures must stand outside one.
    else expect(loose.length > 10).toBe(true)
    for (const words of [isStale ? 'No recent reading' : 'Over capacity', 'iOS Simulator (TheFates)', '18 GB of 24 GB', 'Warm', '34°C', 'Bluetooth', 'iPhone 17', 'Old chat']) expect(drawn).toContain(words)
    await pane.press({ key: 'ask' })
    expect(asked.length).toBe(1)
    expect(asked[0]).toContain('until I say yes')
    await pane.unmount()

    const band = await $.ui.mount({
      plugin: 'vitals', surface, component: 'AbovePrompt',
      props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} },
    })
    const meters = JSON.stringify(await band.drawn())
    for (const words of ['CPU', 'Memory', 'Heat', surface === 'terminal' ? 'Disk' : 'Storage']) expect(meters).toContain(words)
    // Each icon says what it is when pointed at.
    if (surface !== 'terminal') expect((meters.match(/"hover":\{"display":"flex"\}/g) ?? []).length).toBe(4)
    // Bars only: no verdict and no figures. An old reading draws no fill at all.
    expect(meters).not.toContain('capacity')
    const fills = surface === 'terminal' ? /"backgroundColor":"(success|warning|error)"/g : /fill=\\"url/g
    expect((meters.match(fills) ?? []).length).toBe(isStale ? 0 : 4)
    await band.unmount()
  })
}

for (const [name, isListed, isDrawn, expected] of [
  ['opens a closed pane', false, false, ['close', 'open']],
  ['closes a pane that is on screen, and the side bar with it', true, true, ['close_pane all', 'close']],
  ['brings back a pane whose side panel was hidden', true, false, ['close', 'open']],
] as const) {
  test(`the panel button ${name}`, async ($, on) => {
    const clock = mock.clock(on, { now: 1000 })
    const store: Record<string, unknown> = { 'sample-3': { ...sample, at: 1000 }, 'claimedAt-3': 1000, 'disk-1': { at: 1000, parts: [] } }
    on('store.get', (_, e) => (e.isVersioned ? { value: store[e.key], version: 1 } : { value: store[e.key] }))
    on('store.set', (_, e) => {
      store[e.key] = e.value
      return { value: { isSet: true, version: 2 } }
    })
    on('ui.toast', () => ({ value: undefined }))
    on('ui.render', { component: 'AbovePrompt' }, ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('session.attach', (_, e) => ({ clientId: e.clientId }))
    on('ui.panes', () => ({
      value: isListed ? [{ id: 'vitals', title: 'Vitals', isShown: true, isFocused: false, isPlaced: true }] : [],
    }))
    const did: string[] = []
    on('ui.close', () => {
      did.push('close')
      return { value: undefined }
    })
    on('mcp.call', (_, e) => {
      did.push(`${e.tool} ${String(e.args?.pane)}`)
      return { value: { content: [] } } as never
    })
    on('ui.open', () => {
      did.push('open')
      return { value: { isPlaced: true } }
    })
    await $.session.attach({ surface: 'desktop', clientId: 'app' })
    for (let i = 0; i < 5; i += 1) await clock.advance(1)
    const mountPane = () => $.ui.mount({
      plugin: 'vitals', surface: 'desktop', component: 'Pane', requestId: 'vitals',
      props: { title: 'Vitals', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
    })
    const pane = isDrawn ? await mountPane() : undefined
    // Nothing floats in the side panel, where the app would print it over the lines above.
    if (pane !== undefined) expect(JSON.stringify(await pane.drawn())).not.toContain('"position":"absolute"')
    const band = await $.ui.mount({
      plugin: 'vitals', surface: 'desktop', component: 'AbovePrompt',
      props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} },
    })
    const tipsAtFirst = JSON.stringify(await band.drawn()).split('"position":"absolute"').length - 1
    // A press on a meter opens its card, and a second press closes it.
    const card = async () => JSON.stringify(await band.drawn()).includes('iOS Simulator (TheFates)')
    expect(await card()).toBe(false)
    await band.press({ key: 'meter-cpu' })
    expect(await card()).toBe(true)
    await band.press({ key: 'meter-cpu' })
    expect(await card()).toBe(false)

    // The row is written before what opens above it, so its tooltips keep their numbers; the button just pressed has none.
    await band.press({ key: 'meter-cpu' })
    const open = await band.drawn().then(tree => JSON.stringify(tree))
    expect(open.indexOf('meter-cpu') < open.indexOf('"key":"card"')).toBe(true)
    // What opens has no tooltips of its own, only the row's icons do.
    await band.press({ key: 'unfold' })
    await band.press({ key: 'unfold' })
    const all = JSON.stringify(await band.drawn())
    expect(all.slice(all.indexOf('"key":"overview"'))).not.toContain('"position":"absolute"')
    await band.press({ key: 'unfold' })
    await band.press({ key: 'meter-cpu' })
    await band.press({ key: 'meter-cpu' })
    const tips = (tree: string) => tree.split('"position":"absolute"').length - 1
    expect(tips(JSON.stringify(await band.drawn()))).toBe(tipsAtFirst - 1)

    // A press ends at once, before any of its work, or the app would draw a loading circle.
    await band.press({ key: 'why' })
    expect(did).toEqual([])
    for (let i = 0; i < 20; i += 1) {
      if (isDrawn) await pane?.drawn()
      await clock.advance(50)
    }
    expect(did).toEqual([...expected])
    // The arrow opens the overview and closes whatever is open; the row stays throughout.
    const drawn = async () => JSON.stringify(await band.drawn())
    await band.press({ key: 'unfold' })
    for (const words of ['"key":"overview"', 'meter-cpu', 'Collapse']) expect(await drawn()).toContain(words)
    await band.press({ key: 'unfold' })
    expect(await drawn()).not.toContain('"key":"overview"')
    await band.press({ key: 'meter-cpu' })
    await band.press({ key: 'unfold' })
    expect(await card()).toBe(false)
    expect(await drawn()).toContain('meter-cpu')
    await pane?.unmount()
    await band.unmount()
  })
}

test('storage is split by folder, and the parts never pass what is in use', () => {
  const health = assess(sample)
  const disk = parseDisk('Apps|104857600\nTiny|10\nXcode and simulators|209715200\n', 1000)
  expect(disk.parts.map(p => p.name)).toEqual(['Xcode and simulators', 'Apps'])
  const u = usage('disk', sample, health, disk, 1000)
  expect(u.parts.map(p => [p.name, p.figure])).toEqual([['Xcode and simulators', '200 GB'], ['Apps', '100 GB'], ['Everything else', '1.3 TB']])
  expect(usage('disk', sample, health, null, 1000).note).toContain('Measuring')
  const hog = { ...sample, byMem: [{ name: 'Hog', cpu: 0, mem: 40 * GB, top: '' }] }
  expect(Math.round(usage('memory', hog, health, null, 1000).bar.reduce((n, b) => n + b.share, 0))).toBe(75)
})

test('on the new-chat screen no picture sits in a button, where the app would drop it', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'shown-2', value: { sample, isAlerting: true, isStale: false } }, version: 1 } }))
  const band = await $.ui.mount({
    plugin: 'vitals', surface: 'desktop', component: 'AbovePrompt', requestId: 'above-prompt-draft',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 80, scroll: { offset: 0, bodyRows: 1 }, view: {} },
  })
  const kinds: string[] = []
  const walk = (node: unknown, isInButton: boolean) => {
    if (typeof node !== 'object' || node === null) return
    const { type, children } = node as { type?: string; children?: unknown[] }
    if (type === 'Svg') kinds.push(isInButton ? 'lost' : 'drawn')
    for (const child of children ?? []) walk(child, isInButton || type === 'Button')
  }
  walk(await band.drawn(), false)
  expect(kinds).toEqual(Array(8).fill('drawn'))
})
