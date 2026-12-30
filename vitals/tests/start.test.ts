import { expect, mock, test } from 'claude-code/testing'
import type { RenderElement } from 'claude-code'

for (const [name, surfaces, wakes, expected] of [
  ['a desktop chat starts watching once the app attaches', [], 'attach', 1],
  ['a reload in an attached desktop chat starts watching', ['desktop'], 'none', 1],
  ['being asked to draw starts watching', [], 'draw', 1],
  ['a scripted run never does', [], 'none', 0],
] as const) {
  test(name, async ($, on) => {
    let looks = 0
    const clock = mock.clock(on, { now: 1000 })
    on('command.register', () => ({ value: { command: 'vitals' } }))
    on('session.surfaces', () => ({ value: surfaces }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.attach', (_, e) => ({ clientId: e.clientId }))
    on('ui.render', { component: 'AbovePrompt' }, ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
    on('store.get', (_, e) => {
      if (e.key === 'claimedAt-3') looks += 1
      return (e.isVersioned ? { value: 1000, version: 1 } : { value: undefined }) as never
    })

    await $.session.start({ cwd: '/', surface: null, isInteractive: false })
    if (wakes === 'attach') await $.session.attach({ surface: 'desktop', clientId: 'app' })
    if (wakes === 'draw') {
      await $.ui.mount({
        plugin: 'vitals', surface: 'desktop', component: 'AbovePrompt',
        props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} },
      })
    }
    await clock.advance(1)
    expect(looks).toBe(expected)
    await clock.advance(10_000)
    expect(looks).toBe(expected * 2)
  })
}
