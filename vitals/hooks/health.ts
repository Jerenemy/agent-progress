import type { App, Capacity, Check, Group, Health, Level, Sample, Stuck, Verdict } from '../types'

const GB = 1024 ** 3

/** Reads only; about a second, most of it `top` working out real memory use. */
export const SCRIPT = `
export LC_ALL=C
echo "#sys"; /usr/sbin/sysctl -n hw.ncpu hw.memsize kern.memorystatus_vm_pressure_level vm.loadavg vm.swapusage
echo "#cpu"; /usr/sbin/iostat -n 0 -c 2 -w 2 | /usr/bin/tail -1
echo "#heat"; /usr/bin/notifyutil -g com.apple.system.thermalpressurelevel
/usr/sbin/ioreg -rn AppleSmartBattery | /usr/bin/grep '"Temperature" ='
echo "#vm"; /usr/bin/vm_stat
echo "#disk"; /bin/df -k /System/Volumes/Data | /usr/bin/tail -1
echo "#top"; /usr/bin/top -l 1 -stats pid,mem | /usr/bin/awk 'f; /^PID/ {f = 1}'
echo "#ps"; /bin/ps -Axo pid=,ppid=,pcpu=,etime=,time=,comm=
echo "#sims"
/bin/ps -Axo pid=,args= | /usr/bin/grep '[l]aunchd_sim /' | while read -r pid name plist; do
  dir="\${plist%/data/*}"
  echo "$pid \${dir##*/} $(/usr/bin/plutil -extract name raw "$dir/device.plist" 2>/dev/null)"
done
echo "#chats"
for f in "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/sessions/*.json; do [ -f "$f" ] && /bin/cat "$f" && echo; done
exit 0
`

const KNOWN: Record<string, string> = {
  BTLEServer: 'Bluetooth',
  bluetoothd: 'Bluetooth',
  fileproviderd: 'iCloud and cloud drive syncing',
  bird: 'iCloud Drive syncing',
  cloudd: 'iCloud syncing',
  mds: 'Spotlight search indexing',
  mds_stores: 'Spotlight search indexing',
  mdworker_shared: 'Spotlight search indexing',
  WindowServer: 'Drawing the screen',
  kernel_task: 'macOS itself (often cooling the Mac)',
  diskimagesiod: 'Mounted disk images',
  backupd: 'Time Machine backup',
  photoanalysisd: 'Photos analysis',
  XProtectService: 'macOS malware scan',
}

/** Which app a process belongs to, as a person would name it. */
export function appOf(path: string): string {
  const name = path.split('/').pop() ?? path
  if (path.includes('/CoreSimulator/')) return 'iOS Simulator'
  if (/\/Xcode[^/]*\.app\/|\/Library\/Developer\//.test(path)) return 'Xcode'
  const app = /\/([^/]+)\.app\//.exec(path)
  if (/^claude$/i.test(name) || /^Claude( |$)/.test(app?.[1] ?? '')) return 'Claude'
  if (app?.[1] !== undefined) return app[1]

  return KNOWN[name] ?? name
}

const seconds = (t: string) => {
  const [days, clock] = t.includes('-') ? t.split('-') : ['0', t]

  return Number(days) * 86400 + (clock ?? '').split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

const DORMANT = 30 * 60

const UNIT: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: GB }
const size = (text: string) => {
  const m = /([\d.]+)([BKMG])/.exec(text)

  return m === null ? 0 : Number(m[1]) * (UNIT[m[2] ?? 'B'] ?? 1)
}

export function parse(out: string, at: number, earlier: number[] = []): Sample {
  const part = (name: string) => (out.split(`#${name}\n`)[1] ?? '').split(/^#/m)[0]?.trim().split('\n') ?? []
  const [cores, memTotal, pressure, load, swap] = part('sys')
  const loads = (load ?? '').match(/[\d.]+/g)?.map(Number) ?? []
  const disk = (part('disk')[0] ?? '').trim().split(/\s+/)
  const n = Number(cores)
  const vm = part('vm').join('\n')
  const page = Number(/page size of (\d+)/.exec(vm)?.[1] ?? Number.NaN)
  const pages = (name: string) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(vm)?.[1] ?? Number.NaN)
  const held =
    pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor')
  const cpuReadings = [
    ...earlier.slice(-2),
    100 - Number((part('cpu')[0] ?? '').trim().split(/\s+/)[2] ?? Number.NaN),
  ]
  const heat = part('heat').join('\n')
  const level = /thermalpressurelevel (\d+)/.exec(heat)?.[1]
  const battery = /"Temperature" = (\d+)/.exec(heat)?.[1]
  const real = new Map(
    part('top').map(line => {
      const [pid, mem] = line.trim().split(/\s+/)
      return [Number(pid), size(mem ?? '')] as const
    }),
  )

  const apps = new Map<string, App & { peak: number }>()
  const stuck: Stuck[] = []
  const procs = new Map<number, { parent: number; cpu: number; mem: number; age: number }>()
  for (const line of part('ps')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line)
    if (m === null) continue
    const [pid, cpu] = [Number(m[1]), Number(m[3])]
    const [age, spent, path] = [seconds(m[4] ?? ''), seconds(m[5] ?? ''), m[6] ?? '']
    const name = appOf(path)
    const own = path.split('/').pop() ?? path
    // Not `rss`, which counts memory that processes share once for each of them:
    // a simulator's few hundred processes would look several times too large.
    const mem = real.get(pid) ?? 0
    procs.set(pid, { parent: Number(m[2]), cpu, mem, age })
    const app = apps.get(name) ?? { name, cpu: 0, mem: 0, top: '', peak: -1 }
    app.cpu += cpu
    app.mem += mem
    if (cpu > app.peak) Object.assign(app, { peak: cpu, top: own })
    apps.set(name, app)
    const isService = /^\/(usr|System)\//.test(path) && own !== 'WindowServer' && own !== 'kernel_task'
    if (isService && cpu >= 60 && age > 1800 && spent / age > 0.4) stuck.push({ pid, name: own, cpu, seconds: age })
  }
  // A process and everything it started, however deep.
  const tree = (root: number) => {
    const sum = { cpu: 0, mem: 0 }
    for (const [pid, p] of procs) {
      let at: number | undefined = pid
      for (let hops = 0; at !== undefined && at > 1 && at !== root && hops < 40; hops += 1) at = procs.get(at)?.parent
      if (at === root) {
        sum.cpu += p.cpu
        sum.mem += p.mem
      }
    }

    return sum
  }
  const heaviest = (groups: Group[]) => groups.sort((a, b) => b.mem - a.mem)
  const sims = part('sims').flatMap((line): Group[] => {
    const [pid, id, ...name] = line.trim().split(' ')
    const root = procs.get(Number(pid))

    return root === undefined || id === undefined
      ? []
      : [{ id, name: name.join(' ') || 'Simulator', seconds: root.age, ...tree(Number(pid)) }]
  })
  const dormant = part('chats').flatMap((line): Group[] => {
    try {
      const c = JSON.parse(line)
      const idle = (at - Number(c.statusUpdatedAt)) / 1000

      return c.status === 'idle' && idle >= DORMANT && procs.has(c.pid)
        ? [{ id: String(c.sessionId), name: String(c.name ?? 'Untitled chat'), seconds: idle, ...tree(c.pid) }]
        : []
    } catch {
      return []
    }
  })
  const ranked = (key: 'cpu' | 'mem') =>
    [...apps.values()]
      .sort((a, b) => b[key] - a[key])
      .slice(0, 5)
      .map(({ name, cpu, mem, top }) => ({ name, cpu, mem, top }))

  const sample: Sample = {
    at,
    cores: n,
    // The middle of the last three, so one odd second does not swing the meter.
    cpu: [...cpuReadings].sort((a, b) => a - b)[Math.floor(cpuReadings.length / 2)] ?? Number.NaN,
    cpuReadings,
    load1: (loads[0] ?? 0) / n,
    load5: (loads[1] ?? 0) / n,
    memTotal: Number(memTotal),
    swapUsed: size(/used = (\S+)/.exec(swap ?? '')?.[1] ?? ''),
    memUsed: Math.min(Number(memTotal), held * page),
    pressure: Number(pressure),
    heat: level === undefined ? null : Number(level),
    batteryC: battery === undefined ? null : Number(battery) / 100,
    diskTotal: Number(disk[1]) * 1024,
    diskFree: Number(disk[3]) * 1024,
    byCpu: ranked('cpu'),
    byMem: ranked('mem'),
    stuck,
    sims: heaviest(sims),
    dormant: heaviest(dormant),
  }
  const isWhole = [sample.cores, sample.cpu, sample.memTotal, sample.pressure, sample.memUsed, sample.diskTotal, sample.diskFree].every(
    v => Number.isFinite(v) && v >= 0,
  )
  if (!isWhole || sample.diskTotal === 0 || apps.size === 0 || real.size < 2) throw new Error('could not read the system figures')

  return sample
}

export const gb = (bytes: number) => {
  const n = bytes / GB

  return n >= 1000 ? `${(n / 1024).toFixed(1)} TB` : n >= 10 ? `${Math.round(n)} GB` : `${n.toFixed(1)} GB`
}

export const label = (a: App) =>
  a.top === '' || KNOWN[a.top] !== undefined || a.top.toLowerCase().startsWith(a.name.toLowerCase()) ? a.name : `${a.name} (${a.top})`

const pick = (bad: boolean, warn: boolean): Level => (bad ? 'bad' : warn ? 'warn' : 'ok')

export function assess(s: Sample): Health {
  const queue = s.load1.toFixed(1)
  // Work queueing (load) counts only while the processor is really flat out: load
  // lags by minutes and also counts threads that are not short of a core. Both
  // load windows must agree too, so a short build is not called an overload.
  const isFlatOut = s.cpu >= 85
  const cpu = pick(isFlatOut && s.load1 >= 3 && s.load5 >= 2, isFlatOut)
  const memory = pick(s.pressure >= 4, s.pressure >= 2)
  const free = s.diskFree / s.diskTotal
  const heat = pick((s.heat ?? 0) >= 2, s.heat === 1)
  const storage = pick(s.diskFree < 15 * GB || free < 0.03, s.diskFree < 40 * GB || free < 0.08)
  const isSwapping = s.swapUsed > s.memTotal * 0.15

  const checks: Record<keyof Health, Check> = {
    cpu: {
      level: cpu,
      word: { ok: 'Keeping up', warn: 'Maxed out', bad: 'Overloaded' }[cpu],
      detail:
        cpu !== 'bad'
          ? ''
          : `About ${queue} times more work than it can do at once, so everything waits its turn.`,
      used: s.cpu,
    },
    memory: {
      level: memory,
      word: { ok: 'Enough', warn: 'Tight', bad: 'Out of memory' }[memory],
      detail:
        memory !== 'ok'
          ? `macOS says memory is short, and ${gb(s.swapUsed)} has spilled onto the disk, which is much slower.`
          : isSwapping
            ? `${gb(s.swapUsed)} more has spilled onto the disk.`
            : '',
      used: (s.memUsed / s.memTotal) * 100,
    },
    storage: {
      level: storage,
      word: { ok: 'Plenty', warn: 'Getting full', bad: 'Almost full' }[storage],
      detail: '',
      used: (1 - free) * 100,
    },
    heat: {
      level: heat,
      word: s.heat === null ? 'Unknown' : { ok: 'Normal', warn: 'Warm', bad: 'Hot' }[heat],
      detail: {
        ok: '',
        warn: 'Warm enough that macOS may start slowing it down.',
        bad: 'macOS is slowing the Mac down to cool it.',
      }[heat],
      // macOS gives steps, not degrees.
      used: s.heat === null ? 0 : ([20, 60, 85][s.heat] ?? 100),
    },
  }

  return checks
}

export const worst = (h: Health): Level => {
  const levels = [h.cpu.level, h.memory.level, h.storage.level, h.heat.level]

  return levels.includes('bad') ? 'bad' : levels.includes('warn') ? 'warn' : 'ok'
}

const SAYS: Record<Capacity, [string, string]> = {
  spare: ['Room to spare', 'You could run a good deal more.'],
  used: ['Well used', 'Working hard but healthy, with some room left.'],
  full: ['At full capacity', 'Doing all it can. Anything more will slow things down.'],
  over: ['Over capacity', 'It has more to do than it can handle, so things are slower than they should be.'],
}

/** The one answer: is there room, or is this Mac doing too much? Storage is judged apart. */
export function verdict(s: Sample, h: Health): Verdict {
  const capacity: Capacity =
    [h.cpu, h.memory, h.heat].some(c => c.level === 'bad')
      ? 'over'
      : [h.cpu, h.memory, h.heat].some(c => c.level === 'warn')
        ? 'full'
        : s.cpu >= 45 || s.swapUsed > s.memTotal * 0.15
          ? 'used'
          : 'spare'
  const [word, detail] = SAYS[capacity]

  return { capacity, word, detail }
}

export const ago = (s: number) =>
  s < 3600 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} hours` : `${Math.round(s / 86_400)} days`

export const nameOf = (process: string) => KNOWN[process] ?? process

/** What the button sends: the readings, and firm limits on what may be done about them. */
export function request(s: Sample, h: Health): string {
  const groups = (all: Group[], what: string) =>
    all.map(g => `${g.name} [${g.id}] ${gb(g.mem)}, ${Math.round(g.cpu)}% of a core, ${what} ${ago(g.seconds)}`).join('; ') || 'none'
  const list = (apps: App[], show: (a: App) => string) => apps.map(a => `${label(a)} ${show(a)}`).join('; ')

  return [
    'My Mac may be overloaded. Find out what is at fault, tell me in plain words, and say what you can fix.',
    '',
    'Readings from the vitals mod:',
    `- Processor: ${h.cpu.word}. Load per core ${s.load1.toFixed(1)} (1 min), ${s.load5.toFixed(1)} (5 min). Top: ${list(s.byCpu, a => `${Math.round(a.cpu)}% of a core`)}`,
    `- Memory: ${h.memory.word}. ${gb(s.memUsed)} of ${gb(s.memTotal)} held, swap ${gb(s.swapUsed)}. Top: ${list(s.byMem, a => gb(a.mem))}`,
    `- Storage: ${h.storage.word}. ${gb(s.diskFree)} free of ${gb(s.diskTotal)}.`,
    `- Heat: ${h.heat.word}.`,
    `- Overall: ${verdict(s, h).word}`,
    `- Running simulators: ${groups(s.sims, 'up')}`,
    `- Dormant Claude chats: ${groups(s.dormant, 'idle')}`,
    ...s.stuck.map(p => `- Possibly stuck: ${p.name} (pid ${p.pid}), ${Math.round(p.cpu)}% of a core, up ${Math.round(p.seconds / 3600)} hours`),
    '',
    'Check these are still true first, with light read-only commands. If storage is short, look for what is large and safe to rebuild (caches, old simulators, build output).',
    'Do not quit, kill, restart or delete anything until I say yes to that specific thing. Other Claude chats may be using the simulators and builds you see.',
  ].join('\n')
}
