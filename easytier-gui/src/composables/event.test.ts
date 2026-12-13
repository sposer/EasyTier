import { expect, it, vi } from 'vitest'
import { GUIRemoteClient } from '../modules/api'
import { listenGlobalEvents } from './event'

const listeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => Promise<void>>())
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => Promise<void>) => {
    listeners.set(name, handler)
    return () => listeners.delete(name)
  },
}))
vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'windows' }))
vi.mock('easytier-frontend-lib', () => ({ NetworkTypes: {}, Utils: {} }))
vi.mock('./backend', () => ({}))
vi.mock('./mobile_vpn', () => ({}))

it('notifies GUI subscribers after a network starts and releases them on unsubscribe', async () => {
  const stop = await listenGlobalEvents()
  const changed = vi.fn()
  const unsubscribe = new GUIRemoteClient().subscribe_network_started(changed)
  const id = '00000000-0000-0000-0000-000000000001'
  try {
    await listeners.get('post_run_network_instance')!({ payload: id })
    expect(changed).toHaveBeenCalledWith(id)
    unsubscribe()
    await listeners.get('post_run_network_instance')!({ payload: id })
    expect(changed).toHaveBeenCalledOnce()
  }
  finally {
    unsubscribe()
    stop()
  }
})
