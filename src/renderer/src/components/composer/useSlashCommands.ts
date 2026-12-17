import { useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { skillCommandName } from '../../../../shared/skill-mentions'
import { api, type SlashCommand } from '../../ipc/api'
import { filterSlashCommands, slashQuery } from './commands'

/** Only plain text from the document start to the caret belongs to the command query. */
function readSlashTarget(editor: Editor) {
  const { selection } = editor.state
  const { $from } = selection
  if (!selection.empty || $from.depth !== 1 || $from.start() !== 1 || !$from.parent.isTextblock) return null
  let plainText = true
  $from.parent.nodesBetween(0, $from.parentOffset, (node) => {
    if (!node.isText) plainText = false
  })
  if (!plainText) return null
  const query = slashQuery($from.parent.textBetween(0, $from.parentOffset))
  return query === null ? null : { from: 1, to: selection.from, query }
}

export interface UseSlashCommandsOptions {
  /** Uses this command list directly instead of fetching Pi session commands via IPC. */
  externalCommands?: SlashCommand[]
  /** Optional secondary sort priority within each command group (lower sorts first). */
  priority?: (command: SlashCommand) => number
  /** Maps a chosen slash command to `skillMention` node attrs, or null to insert plain `/<name> `. */
  buildSkillNodeAttrs?: (command: SlashCommand) => {
    name: string
    description?: string
    command?: string
    provider?: string
  } | null
}

export function useSlashCommands(
  sessionId: string | null,
  editor: Editor | null,
  disabled = false,
  options?: UseSlashCommandsOptions
) {
  const externalCommands = options?.externalCommands
  const priority = options?.priority
  const buildSkillNodeAttrs = options?.buildSkillNodeAttrs
  const usesExternal = externalCommands !== undefined
  const [commands, setCommands] = useState<SlashCommand[]>([])
  const [index, setIndex] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [generation, setGeneration] = useState(0)
  const request = useRef<{ sessionId: string } | null>(null)
  const [target, setTarget] = useState<ReturnType<typeof readSlashTarget>>(null)
  const query = target?.query ?? null

  useEffect(() => {
    if (!editor) {
      setTarget(null)
      return
    }
    const recompute = () => setTarget(disabled ? null : readSlashTarget(editor))
    recompute()
    // Silent draft restoration can change the query without changing the selection.
    editor.on('transaction', recompute)
    return () => {
      editor.off('transaction', recompute)
    }
  }, [editor, disabled])

  useEffect(() => {
    if (usesExternal) return
    request.current = null
    setCommands([])
    return () => { request.current = null }
  }, [sessionId, usesExternal])

  useEffect(() => { setDismissed(false) }, [sessionId, query])
  useEffect(() => {
    if (usesExternal) return
    return api.onPluginsChanged(() => {
      request.current = null
      setCommands([])
      setGeneration((value) => value + 1)
    })
  }, [usesExternal])

  useEffect(() => {
    if (usesExternal || !sessionId || query === null || request.current?.sessionId === sessionId) return
    const pending = { sessionId }
    request.current = pending
    void api.getCommands(sessionId).then(
      (list) => {
        if (request.current === pending) setCommands(list)
      },
      () => {
        if (request.current !== pending) return
        request.current = null
        setCommands([])
      }
    )
  }, [usesExternal, sessionId, query, generation])

  const sourceCommands = externalCommands ?? commands
  const filtered = useMemo(
    () => filterSlashCommands(sourceCommands, query, priority),
    [sourceCommands, query, priority]
  )
  useEffect(() => { setIndex(0) }, [query, sourceCommands])
  const open = !disabled && query !== null && !dismissed && filtered.length > 0
  const selectedIndex = Math.min(index, Math.max(0, filtered.length - 1))

  const select = (command: SlashCommand) => {
    const live = editor && !disabled ? readSlashTarget(editor) : null
    if (editor && live) {
      const skillAttrs = buildSkillNodeAttrs
        ? buildSkillNodeAttrs(command)
        : (() => {
            const skillName = command.source === 'skill' ? skillCommandName(command.name) : null
            return skillName
              ? { name: skillName, ...(command.description ? { description: command.description } : {}) }
              : null
          })()
      editor.chain().focus().insertContentAt(
        { from: live.from, to: live.to },
        skillAttrs
          ? [
              { type: 'skillMention', attrs: skillAttrs },
              { type: 'text', text: ' ' }
            ]
          : { type: 'text', text: `/${command.name} ` }
      ).run()
    }
    setDismissed(true)
  }

  const handleKeyDown = (event: KeyboardEvent): boolean => {
    if (!open) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      setIndex((current) => (current + direction + filtered.length) % filtered.length)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setDismissed(true)
      return true
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault()
      select(filtered[selectedIndex])
      return true
    }
    return false
  }

  return { open, filtered, index: selectedIndex, setIndex, select, dismiss: () => setDismissed(true), handleKeyDown }
}

export type SlashCommands = ReturnType<typeof useSlashCommands>
