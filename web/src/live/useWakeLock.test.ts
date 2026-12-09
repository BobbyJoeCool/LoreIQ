// Unit tests for useWakeLock: keeping the screen on, and when it can't be.
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useWakeLock, wakeLockNote } from './useWakeLock'

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'wakeLock')
})

function fakeWakeLock(request: () => Promise<WakeLockSentinel>) {
  const wakeLock = { request: vi.fn(request) }
  Object.defineProperty(navigator, 'wakeLock', { value: wakeLock, configurable: true })
  return wakeLock
}

// A sentinel that, like the browser's, fires "release" when it lets go.
function sentinel() {
  const lock = new EventTarget() as WakeLockSentinel
  Object.assign(lock, {
    release: vi.fn(async () => {
      lock.dispatchEvent(new Event('release'))
    }),
  })
  return lock
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('useWakeLock', () => {
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('keeps the screen on, and lets go when the screen closes', async () => {
    vi.stubGlobal('isSecureContext', true)
    const lock = sentinel()
    const wakeLock = fakeWakeLock(async () => lock)

    const { result, unmount } = renderHook(() => useWakeLock())

    await waitFor(() => expect(result.current).toBe('on'))
    expect(wakeLock.request).toHaveBeenCalledWith('screen')
    unmount()
    expect(lock.release).toHaveBeenCalled()
  })

  it('asks again when the page comes back into view', async () => {
    vi.stubGlobal('isSecureContext', true)
    const wakeLock = fakeWakeLock(async () => sentinel())
    const { result } = renderHook(() => useWakeLock())
    await waitFor(() => expect(result.current).toBe('on'))

    act(() => setVisibility('hidden'))
    expect(wakeLock.request).toHaveBeenCalledTimes(1)
    act(() => setVisibility('visible'))

    await waitFor(() => expect(wakeLock.request).toHaveBeenCalledTimes(2))
  })

  it('reports a lock the browser takes back while the screen is open (low battery, say)', async () => {
    vi.stubGlobal('isSecureContext', true)
    const lock = sentinel()
    fakeWakeLock(async () => lock)
    const { result } = renderHook(() => useWakeLock())
    await waitFor(() => expect(result.current).toBe('on'))

    act(() => {
      lock.dispatchEvent(new Event('release'))
    })

    expect(result.current).toBe('refused')
  })

  it('stays quiet about a release while the page is hidden, and asks again on return', async () => {
    vi.stubGlobal('isSecureContext', true)
    const lock = sentinel()
    const wakeLock = fakeWakeLock(async () => lock)
    const { result } = renderHook(() => useWakeLock())
    await waitFor(() => expect(result.current).toBe('on'))

    act(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      lock.dispatchEvent(new Event('release'))
    })
    expect(result.current).toBe('on')
    act(() => setVisibility('visible'))

    await waitFor(() => expect(wakeLock.request).toHaveBeenCalledTimes(2))
    expect(result.current).toBe('on')
  })

  it('reports plain HTTP, where browsers don’t offer it, without asking', () => {
    vi.stubGlobal('isSecureContext', false)
    const wakeLock = fakeWakeLock(async () => sentinel())

    const { result } = renderHook(() => useWakeLock())

    expect(result.current).toBe('insecure')
    expect(wakeLock.request).not.toHaveBeenCalled()
  })

  it('reports a browser without it', () => {
    vi.stubGlobal('isSecureContext', true)

    const { result } = renderHook(() => useWakeLock())

    expect(result.current).toBe('unsupported')
  })

  it('reports a refusal', async () => {
    vi.stubGlobal('isSecureContext', true)
    fakeWakeLock(async () => {
      throw new DOMException('Battery saver', 'NotAllowedError')
    })

    const { result } = renderHook(() => useWakeLock())

    await waitFor(() => expect(result.current).toBe('refused'))
  })
})

describe('wakeLockNote', () => {
  it('says nothing while the screen is kept on or still asking', () => {
    expect(wakeLockNote('on')).toBeNull()
    expect(wakeLockNote('pending')).toBeNull()
  })

  it('says why the screen may go dark otherwise', () => {
    expect(wakeLockNote('insecure')).toMatch(/only keep it on over HTTPS/)
    expect(wakeLockNote('unsupported')).toMatch(/this browser can't keep it on/)
    expect(wakeLockNote('refused')).toMatch(/battery saver/)
  })
})
