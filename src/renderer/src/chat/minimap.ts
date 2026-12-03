import type { Translate } from '../../../shared/i18n'
import { renderKeyForTurn, type Turn } from './turns'
import type { TurnSummary } from '../ipc/api'

/**
 * One minimap row. Loaded turns describe themselves from the projected payload; turns the renderer
 * never loaded carry only their weight, so the bar keeps a scale without parsing the conversation.
 */
export interface MinimapItem {
  id: string
  turnId: string
  label: string
  length: number
  hasImages: boolean
  /** The turn's index in the whole branch: a window's rows are not the branch's first rows. */
  turn: number
}

export interface MinimapItems {
  count: number
  itemAt(index: number): MinimapItem
  indexOfTurn(turn: number): number
  maxLength(): number
}

export interface MinimapPreview {
  question: string
  answer: string
  hasQuestionImage: boolean
  hasAnswerImage: boolean
  streaming: boolean
  error: boolean
}

function preview(text: string | undefined): string {
  return text?.slice(0, 160).replace(/\s+/g, ' ').trim().slice(0, 60) ?? ''
}

function turnText(turn: Turn) {
  const content = turn.user?.content
  const user = turn.bash
    ? [`!${turn.bash.command}`]
    : typeof content === 'string'
      ? [content]
      : content?.flatMap((block) => block.type === 'text' ? [block.text] : []) ?? []
  const answer = turn.answer.flatMap((block) => block.type === 'text' ? [block.text] : [])
  return { content, user, answer }
}

function turnTextLength(user: string[], answer: string[]): number {
  let length = 0
  for (const text of user) length += text.length
  for (const text of answer) length += text.length
  return length
}

export function turnMinimapPreview(turn: Turn): MinimapPreview {
  const { content, user, answer } = turnText(turn)
  return {
    question: user.join('\n').trim(),
    answer: answer.join('\n').trim(),
    hasQuestionImage: typeof content !== 'string' && (content?.some((block) => block.type === 'image') ?? false),
    hasAnswerImage: turn.answer.some((block) => block.type === 'image'),
    streaming: turn.streaming,
    error: Boolean(turn.errorMessage)
  }
}

export function turnMinimapItem(turn: Turn, index: number, t: Translate, weight?: number): MinimapItem {
  const { content, user, answer } = turnText(turn)
  const text = user.find((value) => value.length > 0) ?? answer.find((value) => value.length > 0)
  const hasImages = typeof content !== 'string' && (content?.some((block) => block.type === 'image') ?? false)
  const id = renderKeyForTurn(turn, index)
  const head = t('minimap.turn', { n: index + 1 })
  const snippet = preview(text)
  const label = snippet
    ? `${head}${t('common.labelSeparator')}${snippet}`
    : turn.user
      ? `${head}${t('common.labelSeparator')}${t('turn.imageMessage')}`
      : `${head}${t('common.labelSeparator')}${t('minimap.conversation')}`
  return {
    id,
    turnId: turn.id ?? id,
    label,
    hasImages,
    // A loaded turn is measured like the branch summary measures it, so the bar does not jump
    // between metric when the window pages in. Live turns have no summary row and use text length.
    length: weight ?? turnTextLength(user, answer),
    turn: index
  }
}

export function summaryMinimapItem(summary: TurnSummary, index: number, t: Translate): MinimapItem {
  return {
    id: summary.id,
    turnId: summary.id,
    label: summary.hasImages
      ? `${t('minimap.turn', { n: index + 1 })}${t('common.labelSeparator')}${t('turn.imageMessage')}`
      : t('minimap.turn', { n: index + 1 }),
    length: summary.bytes,
    hasImages: summary.hasImages,
    turn: index
  }
}

/** Project labels for mounted bars only. The rail needs the full weight scale only when docked. */
export function conversationMinimapItems(
  historical: Turn[],
  live: Turn[],
  summary: TurnSummary[],
  windowStart: number,
  t: Translate
): MinimapItems {
  const unloaded = Math.min(windowStart, summary.length)
  let maxLength: number | undefined

  const getWeight = (turn: Turn, index: number): number | undefined => {
    const row = summary[index]
    return row && row.id === turn.id ? row.bytes : undefined
  }

  const getLength = (turn: Turn, weight?: number): number => {
    if (weight !== undefined) return weight
    const { user, answer } = turnText(turn)
    return turnTextLength(user, answer)
  }

  return {
    count: unloaded + historical.length + live.length,
    itemAt(index) {
      if (index < unloaded) return summaryMinimapItem(summary[index], index, t)
      const offset = index - unloaded
      const branchIndex = windowStart + offset
      if (offset >= historical.length) return turnMinimapItem(live[offset - historical.length], branchIndex, t)
      const turn = historical[offset]
      return turnMinimapItem(turn, branchIndex, t, getWeight(turn, branchIndex))
    },
    indexOfTurn(turn) {
      if (turn >= windowStart) return unloaded + turn - windowStart
      return turn < unloaded ? turn : -1
    },
    maxLength() {
      if (maxLength !== undefined) return maxLength
      let longest = 1
      for (let index = 0; index < unloaded; index++) {
        longest = Math.max(longest, summary[index].bytes)
      }
      for (let offset = 0; offset < historical.length; offset++) {
        const turn = historical[offset]
        longest = Math.max(longest, getLength(turn, getWeight(turn, windowStart + offset)))
      }
      for (const turn of live) longest = Math.max(longest, getLength(turn))
      maxLength = longest
      return longest
    }
  }
}
