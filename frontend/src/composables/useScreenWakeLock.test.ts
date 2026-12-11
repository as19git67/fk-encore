import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { useScreenWakeLock } from './useScreenWakeLock'

interface FakeLock {
  released: boolean
  release: () => Promise<void>
  addEventListener: (type: 'release', listener: () => void) => void
  fireRelease: () => void
}

let requests: FakeLock[]
let refuse = false

function fakeLock(): FakeLock {
  const listeners: (() => void)[] = []
  const lock: FakeLock = {
    released: false,
    release: vi.fn(async () => {
      lock.released = true
      listeners.forEach((l) => l())
    }),
    addEventListener: (_t, l) => { listeners.push(l) },
    fireRelease: () => {
      lock.released = true
      listeners.forEach((l) => l())
    },
  }
  return lock
}

function host(active: Ref<boolean>) {
  const app = createApp(defineComponent({
    setup() {
      useScreenWakeLock(active)
      return () => h('div')
    },
  }))
  app.mount(document.createElement('div'))
  return app
}

const flush = async () => { await nextTick(); await Promise.resolve(); await Promise.resolve() }

beforeEach(() => {
  requests = []
  refuse = false
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: vi.fn(async () => {
        if (refuse) throw new Error('NotAllowedError')
        const lock = fakeLock()
        requests.push(lock)
        return lock
      }),
    },
  })
})

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).wakeLock
})

describe('useScreenWakeLock', () => {
  it('holds the screen only while active', async () => {
    const active = ref(false)
    const w = host(active)
    await flush()
    expect(requests).toHaveLength(0)

    active.value = true
    await flush()
    expect(requests).toHaveLength(1)

    active.value = false
    await flush()
    expect(requests[0]!.released).toBe(true)
    w.unmount()
  })

  it('asks again when the tab comes back after the browser dropped the lock', async () => {
    const active = ref(true)
    const w = host(active)
    await flush()
    requests[0]!.fireRelease()
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(requests).toHaveLength(2)
    w.unmount()
  })

  it('releases on unmount', async () => {
    const active = ref(true)
    const w = host(active)
    await flush()
    w.unmount()
    expect(requests[0]!.released).toBe(true)
  })

  it('stays silent when the browser refuses or has no API', async () => {
    refuse = true
    const active = ref(true)
    const w = host(active)
    await flush()
    expect(requests).toHaveLength(0)
    w.unmount()

    delete (navigator as unknown as Record<string, unknown>).wakeLock
    const w2 = host(ref(true))
    await flush()
    w2.unmount()
  })
})
