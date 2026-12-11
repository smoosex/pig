/**
 * Lightweight renderer store syncing Pig's global persona mood for live Bot avatar expression
 * and non-intrusive mood whisper bubbles when background observation shifts mood.
 */
import { create } from 'zustand'
import type { PersonaMoodChangeEvent, PersonaMoodValues, PersonaSnapshot } from '../../../shared/persona'
import { api } from '../ipc/api'
import { t } from '../lib/i18n'
import { classifyMoodShift, moodWhisperFallbackKey, type MoodShiftKind } from '../lib/persona-mood'

export const MOOD_REACTION_MS = 2_400

export interface PersonaMoodReaction {
  id: number
  kind: MoodShiftKind
}

export interface PersonaMoodNotice {
  id: number
  text: string
  kind: MoodShiftKind
  timestamp: number
}

export interface PersonaMoodStoreState {
  loaded: boolean
  active: boolean
  mood: PersonaMoodValues | null
  feeling: string
  reaction: PersonaMoodReaction | null
  notice: PersonaMoodNotice | null

  init: () => Promise<void>
  applySnapshot: (snapshot: PersonaSnapshot) => void
  applyMoodEvent: (event: PersonaMoodChangeEvent) => void
  dismissNotice: () => void
  clearReaction: () => void
}

let subscribed = false
let nextSeq = 0
let reactionTimer: ReturnType<typeof setTimeout> | null = null

function clearReactionTimer(): void {
  if (reactionTimer !== null) {
    clearTimeout(reactionTimer)
    reactionTimer = null
  }
}

function scheduleReactionClear(id: number): void {
  clearReactionTimer()
  reactionTimer = setTimeout(() => {
    reactionTimer = null
    if (usePersonaMoodStore.getState().reaction?.id === id) {
      usePersonaMoodStore.setState({ reaction: null })
    }
  }, MOOD_REACTION_MS)
}

export const usePersonaMoodStore = create<PersonaMoodStoreState>((set, get) => ({
  loaded: false,
  active: false,
  mood: null,
  feeling: '',
  reaction: null,
  notice: null,

  init: async () => {
    const personaApi = api.persona
    if (!personaApi) return
    if (!subscribed) {
      subscribed = true
      personaApi.onMoodChanged?.((event) => {
        get().applyMoodEvent(event)
      })
      personaApi.onChanged?.(() => {
        void personaApi.get().then(
          (snap) => get().applySnapshot(snap),
          () => {}
        )
      })
    }
    try {
      const snap = await personaApi.get()
      get().applySnapshot(snap)
    } catch {
      // Leave store untouched on transient read errors; next persona event will resync.
    }
  },

  applySnapshot: (snap) => {
    if (!snap.active) {
      clearReactionTimer()
      set({
        loaded: true,
        active: false,
        mood: null,
        feeling: '',
        reaction: null,
        notice: null
      })
      return
    }
    set({
      loaded: true,
      active: true,
      mood: {
        pleasantness: snap.mood.pleasantness,
        activation: snap.mood.activation,
        energy: snap.mood.energy
      },
      feeling: snap.mood.feeling
    })
  },

  applyMoodEvent: (event) => {
    const state = get()
    // Observer events are only emitted while SOUL is active; manual slider events still sync mood live.
    const active = event.source === 'observer' ? true : state.active
    if (!active) return
    const kind = classifyMoodShift(event.before, event.after)
    const id = ++nextSeq
    if (event.source === 'observer') {
      const whisper = event.feeling.trim() || t(moodWhisperFallbackKey(kind))
      scheduleReactionClear(id)
      set({
        loaded: true,
        active: true,
        mood: event.after,
        feeling: event.feeling,
        reaction: { id, kind },
        notice: { id, text: whisper, kind, timestamp: event.timestamp }
      })
      return
    }
    // Manual adjustment updates the avatar immediately without popping a redundant whisper bubble.
    set({
      loaded: true,
      mood: event.after,
      feeling: event.feeling
    })
  },

  dismissNotice: () => set({ notice: null }),

  clearReaction: () => {
    clearReactionTimer()
    set({ reaction: null })
  }
}))
