import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'

/** The parts of the Screen Wake Lock API this composable uses. */
interface WakeLockSentinelLike {
  released: boolean
  release: () => Promise<void>
  addEventListener: (type: 'release', listener: () => void) => void
}
interface WakeLockLike {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>
}

function wakeLockApi(): WakeLockLike | null {
  if (typeof navigator === 'undefined') return null
  return (navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock ?? null
}

/**
 * Keeps the screen from dimming or locking while `active` is true — the
 * running slideshow, which nobody touches for minutes.
 *
 * The browser drops the lock on its own whenever the tab is hidden, so it is
 * asked for again when the tab comes back. Without the API (an older browser,
 * plain http) or when the browser refuses (power saving), nothing happens:
 * the screen then behaves as it always did.
 */
export function useScreenWakeLock(active: Ref<boolean>): void {
  let sentinel: WakeLockSentinelLike | null = null
  let requesting = false

  async function acquire() {
    const api = wakeLockApi()
    if (!api || requesting || (sentinel && !sentinel.released)) return
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    requesting = true
    try {
      const lock = await api.request('screen')
      // Stopped while the request was on its way.
      if (!active.value) {
        void lock.release().catch(() => {})
        return
      }
      sentinel = lock
      lock.addEventListener('release', () => {
        if (sentinel === lock) sentinel = null
      })
    } catch {
      // Refused (battery saver, no permission) — keep the default behaviour.
    } finally {
      requesting = false
    }
  }

  function release() {
    const lock = sentinel
    sentinel = null
    if (lock && !lock.released) void lock.release().catch(() => {})
  }

  function onVisibilityChange() {
    if (active.value && document.visibilityState === 'visible') void acquire()
  }

  watch(active, (on) => (on ? void acquire() : release()))

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibilityChange)
    if (active.value) void acquire()
  })
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    release()
  })
}
