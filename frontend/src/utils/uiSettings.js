import { useSyncExternalStore } from 'react'
import * as api from '../api.js'

// Settings of the app itself, loaded once and shared by every page.
// loaded = false until the server answered (then the defaults apply).
let state = { shortcuts: {}, updates_read: [], updates_muted: false, loaded: false }
const listeners = new Set()

function set(next) {
  state = { ...state, ...next }
  listeners.forEach(l => l())
}

export function loadUiSettings() {
  return api.getUiSettings().then(s => set({ ...s, loaded: true })).catch(() => {})
}

// Rejects (and keeps the old settings) when saving fails
export async function saveUiSettings(patch) {
  set({ ...(await api.putUiSettings(patch)), loaded: true })
}

export function useUiSettings() {
  return useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l) }, () => state)
}
