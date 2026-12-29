import { expect, test } from 'claude-code/testing'

import { appOf, assess, parse, request, verdict, worst } from '../hooks/health'

const GB = 1024 ** 3
const MB = 1024 ** 2
const out = (o: { load?: string; idle?: number; heat?: string; pressure?: number; freeKb?: number } = {}) => `#sys
8
${24 * GB}
${o.pressure ?? 1}
{ ${o.load ?? '1.00 1.00 1.00'} }
total = 6144.00M  used = 5056.94M  free = 1087.06M  (encrypted)
#cpu
 60 20 ${o.idle ?? 90}  1.00 1.00 1.00
#heat
${o.heat ?? 'com.apple.system.thermalpressurelevel 0'}
      "Temperature" = 3034
#vm
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages wired down:                        279779.
Pages purgeable:                          14206.
Anonymous pages:                         591581.
Pages occupied by compressor:            329163.
#disk
/dev/disk3s5  1948455240 1492685672 ${o.freeKb ?? 425545848}    78% 11861116 4255458480    0%   /System/Volumes/Data
#top
61389  1989M
91443  771M+
14910  1M
56058  300M
46088  250M
46099  100M
46100  100M
91739  1M
#ps
14910 1  98.0 06-22:05:06 6686:29.41 /usr/sbin/BTLEServer
61389 1 42.0      01:22   0:50.10 /Applications/Xcode.app/Contents/Developer/usr/bin/swift-frontend
56058 91739  97.0      07:47   7:31.52 /Users/x/Library/Developer/CoreSimulator/Devices/A/data/Containers/Bundle/Application/B/My App.app/My App
91443 1   0.9 03-23:34:59 100:00.00 /Applications/Firefox.app/Contents/MacOS/firefox
46088 1   0.0      13:12   0:10.00 claude
46099 46088   0.0      13:12   0:10.00 node
46100 1   0.0      13:12   0:10.00 claude
91739 1   0.0 01-13:43:21   0:10.00 launchd_sim
#sims
91739 2D38-X iPhone 17 Pro
#chats
{"pid":46088,"sessionId":"s1","name":"Old chat","status":"idle","statusUpdatedAt":0}
{"pid":46100,"sessionId":"s2","name":"Working","status":"busy","statusUpdatedAt":0}
{"pid":99999,"sessionId":"s3","name":"Gone","status":"idle","statusUpdatedAt":0}
`

test('reads the figures and groups processes by app', () => {
  const s = parse(out(), 5)
  expect(s.cores).toBe(8)
  expect(Math.round(s.diskFree / GB)).toBe(406)
  expect(s.byMem[0]?.name).toBe('Xcode')
  expect(Math.round((s.byMem[0]?.mem ?? 0) / 1024 ** 2)).toBe(1989)
  expect(s.byCpu[0]?.name).toBe('Bluetooth')
  expect(s.byCpu[1]).toEqual({ name: 'iOS Simulator', cpu: 97, mem: 300 * MB, top: 'My App' })
  expect(appOf('claude')).toBe('Claude')
  // What Activity Monitor calls Memory Used.
  expect((s.memUsed / GB).toFixed(1)).toBe('18.1')
})

test('spots a service stuck for days, not an app or a new process', () => {
  expect(parse(out(), 5).stuck.map(p => p.name)).toEqual(['BTLEServer'])
})

test('a healthy Mac is ok; each shortage is named', () => {
  expect(worst(assess(parse(out(), 5)))).toBe('ok')
  const busy = parse(out({ load: '34.21 29.63 23.29', idle: 2 }), 5)
  expect(assess(busy).cpu.level).toBe('bad')
  // Flat out, but without a lasting queue: at capacity, not over it.
  expect(assess(parse(out({ load: '30.00 4.00 2.00', idle: 2 }), 5)).cpu.level).toBe('warn')
  expect(assess(parse(out({ pressure: 2 }), 5)).memory.level).toBe('warn')
  expect(assess(parse(out({ freeKb: 10 * 1024 * 1024 }), 5)).storage.level).toBe('bad')
})

test('adds up each simulator and each dormant chat, children included', () => {
  const s = parse(out(), 7200_000)
  expect(s.sims).toEqual([{ id: '2D38-X', name: 'iPhone 17 Pro', cpu: 97, mem: 301 * MB, seconds: 135801 }])
  expect(s.dormant.map(c => [c.name, c.mem, c.seconds])).toEqual([['Old chat', 350 * MB, 7200]])
  expect(parse(out(), 60_000).dormant).toEqual([])
})

test('the verdict runs from room to spare to over capacity', () => {
  const at = (load: string, idle: number, pressure = 1) => {
    const s = { ...parse(out({ load, idle, pressure }), 5), swapUsed: 0 }
    return verdict(s, assess(s)).capacity
  }
  expect(at('1.00 1.00 1.00', 90)).toBe('spare')
  expect(at('4.00 4.00 4.00', 45)).toBe('used')
  expect(at('8.00 8.00 8.00', 5)).toBe('full')
  expect(at('34.21 29.63 23.29', 0)).toBe('over')
  // A long queue on paper while half the processor sits idle is not an overload.
  expect(at('34.21 29.63 23.29', 50)).toBe('used')
  expect(at('1.00 1.00 1.00', 90, 4)).toBe('over')
})

test('one odd reading does not swing the processor meter', () => {
  const s = parse(out({ idle: 0 }), 5, [90, 30, 34])
  expect(s.cpuReadings).toEqual([30, 34, 100])
  expect(s.cpu).toBe(34)
})

test('heat has its own meter and counts toward the verdict', () => {
  const at = (heat: string) => {
    const s = parse(out({ heat }), 5)
    return [s.heat, assess(s).heat.level, verdict(s, assess(s)).capacity]
  }
  const level = (n: number) => `com.apple.system.thermalpressurelevel ${n}`
  expect(at(level(0)).slice(0, 2)).toEqual([0, 'ok'])
  expect(at(level(1))).toEqual([1, 'warn', 'full'])
  expect(at(level(2))).toEqual([2, 'bad', 'over'])
  // No answer leaves the meter empty and the other readings standing.
  expect(at('').slice(0, 2)).toEqual([null, 'ok'])
  expect(parse(out(), 5).batteryC).toBe(30.34)
})

test('unreadable output is an error, never a healthy reading', () => {
  let message = ''
  try {
    parse('', 5)
  } catch (error) {
    message = String(error)
  }
  expect(message).toContain('could not read')
})

test('the request to Claude forbids acting without a yes', () => {
  const s = parse(out({ load: '34.21 29.63 23.29' }), 5)
  expect(request(s, assess(s))).toContain('until I say yes')
})
