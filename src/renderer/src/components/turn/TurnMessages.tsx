import { memo, useContext, useMemo, useState, type ReactNode } from 'react'
import { FileText } from 'lucide-react'
import { isExternalAgentProviderId } from '../../../../shared/external-agents'
import { composePromptText, formatPastedTextSize } from '../../../../shared/pasted-text'
import { formatExpandedSkillPreview, parseExpandedSkillPrompt, parseLeadingSkillCommand } from '../../../../shared/skill-mentions'
import type { PigImageContent, PigUserMessage, TextContent } from '../../pi/types'
import { turnImageSrc, type AnswerBlock } from '../../chat/turns'
import { useT } from '../../hooks/useT'
import { cn } from '../../lib/utils'
import { useSessionsStore } from '../../stores/sessions'
import { Bubble, BubbleContent } from '../ui/bubble'
import { Button } from '../ui/button'
import { Message, MessageContent } from '../ui/message'
import { ImageCopyContextMenu } from '../ImageCopyContextMenu'
import { ImageGalleryContext, ImageGalleryScope, ImagePreview } from '../ImagePreview'
import { pairedUserBubbleWidthClass, UserMessageImages, UserMessageMediaStack } from '../UserMessageImages'
import { MarkdownImageContext, MarkdownInlineCodeContext, MarkdownLinkContext, MarkdownText } from '../MarkdownText'
import {
  FileMentionChip,
  FileMentionContext,
  MarkdownChatImage,
  MarkdownFileLink,
  MarkdownInlineCode
} from '../FileMentionChip'
import { renderTextWithIssueChips } from '../IssueMentionNode'
import { PastedTextChip } from '../PastedTextChip'
import { PastedTextPreview } from '../PastedTextPreview'
import { SkillMentionChip } from '../SkillMentionChip'
import { ExternalAgentIcon } from '../external-agents/ExternalAgentIcon'
import { UserMessageActions } from './UserMessageActions'

function userText(message: PigUserMessage): string {
  if (message.pastedText) return message.pastedText.body
  if (typeof message.content === 'string') return message.content
  return message.content
    .filter((b): b is TextContent => b.type === 'text')
    .map((b) => b.text)
    .join('')
}

function userImages(message: PigUserMessage): PigImageContent[] {
  if (typeof message.content === 'string') return []
  return message.content.filter((b): b is PigImageContent => b.type === 'image')
}

function renderUserText(text: string, allowLeadingSkill: boolean): ReactNode {
  if (allowLeadingSkill) {
    const leading = parseLeadingSkillCommand(text)
    if (leading) {
      return (
        <>
          <SkillMentionChip name={leading.name} opensSkill />
          {renderTextWithIssueChips(leading.rest)}
        </>
      )
    }
  }
  return renderTextWithIssueChips(text)
}

function InlinePastedText({
  segments
}: {
  segments: NonNullable<PigUserMessage['pastedText']>['segments']
}) {
  if (!segments) return null
  return (
    <div className="whitespace-pre-wrap break-words">
      {segments.map((segment, index) =>
        segment.type === 'text' ? (
          <span key={index}>{renderUserText(segment.text, index === 0)}</span>
        ) : segment.type === 'file' ? (
          <FileMentionChip key={index} path={segment.path} opensFile />
        ) : segment.type === 'skill' ? (
          <SkillMentionChip
            key={index}
            name={segment.name}
            location={segment.location}
            command={segment.command}
            icon={
              isExternalAgentProviderId(segment.provider)
                ? <ExternalAgentIcon provider={segment.provider} className="size-3.5 shrink-0 text-chart-4" />
                : undefined
            }
            opensSkill
          />
        ) : (
          <PastedTextChip
            key={segment.attachment.id}
            attachment={segment.attachment}
          />
        )
      )}
    </div>
  )
}

export const userBubbleSurface =
  'max-w-full *:data-[slot=bubble-content]:bg-glass-popover-background *:data-[slot=bubble-content]:bg-[image:var(--glass-popover-sheen)] *:data-[slot=bubble-content]:text-glass-prompt-foreground *:data-[slot=bubble-content]:shadow-glass-bubble *:data-[slot=bubble-content]:transition-[background-color,box-shadow] *:data-[slot=bubble-content]:duration-200 *:data-[slot=bubble-content]:motion-reduce:transition-none solid:*:data-[slot=bubble-content]:bg-user-message-background solid:*:data-[slot=bubble-content]:bg-none solid:*:data-[slot=bubble-content]:text-user-message-foreground solid:*:data-[slot=bubble-content]:shadow-none'

export const UserBubble = memo(function UserBubble({
  message,
  sessionId,
  turnId,
  cwd: explicitCwd,
  sessionActions = true
}: {
  message: PigUserMessage
  sessionId?: string
  turnId?: string
  cwd?: string | null
  sessionActions?: boolean
}) {
  const t = useT()
  const images = userImages(message).flatMap((image, i) => {
    const src = turnImageSrc(image)
    return src ? [{ key: i, src }] : []
  })
  const text = userText(message)
  const textAttachments = message.pastedText?.attachments ?? []
  const segments = message.pastedText?.segments
  const expandedSkill = !segments && text ? parseExpandedSkillPrompt(text) : null
  const copyText = message.pastedText && !segments
    ? composePromptText(expandedSkill ? formatExpandedSkillPreview(expandedSkill) : message.pastedText.body, textAttachments)
    : expandedSkill
      ? formatExpandedSkillPreview(expandedSkill)
      : text
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const imageSrcs = useMemo(() => images.map((item) => item.src), [images])
  const previewSrc = previewIndex !== null ? imageSrcs[previewIndex] ?? null : null
  const hasTextBubble = Boolean(segments) || text.length > 0 || textAttachments.length > 0
  const hasPairedMedia = images.length > 0 && hasTextBubble
  const tabCwd = useSessionsStore((state) => sessionId ? state.openTabs.find((tab) => tab.id === sessionId)?.cwd ?? null : null)
  const cwd = explicitCwd !== undefined ? explicitCwd : tabCwd
  const mentionContext = useMemo(() => ({ cwd, sessionId: sessionId ?? null }), [cwd, sessionId])

  const imageGallery = images.length > 0 ? (
    <UserMessageImages
      images={images}
      attachedToText={hasTextBubble}
      onSelect={setPreviewIndex}
      className="self-end"
    />
  ) : null

  const textBubble = hasTextBubble ? (
    <Bubble align="end" className={cn(userBubbleSurface, hasPairedMedia && pairedUserBubbleWidthClass)}>
      <BubbleContent
        className={cn(
          'flex max-w-full flex-col gap-2',
          hasPairedMedia && 'w-full rounded-t-sm rounded-b-2xl',
          (segments || textAttachments.length > 0) && 'border-border'
        )}
      >
        {segments ? (
          <FileMentionContext.Provider value={mentionContext}>
            <InlinePastedText segments={segments} />
          </FileMentionContext.Provider>
        ) : null}
        {!segments ? textAttachments.map((attachment) => (
          <PastedTextPreview
            key={attachment.id}
            text={attachment.text}
            byteSize={attachment.byteSize}
            title={attachment.filename}
          >
            <Button
              type="button"
              variant="outline"
              className="h-auto w-full min-w-0 max-w-full justify-start gap-2 rounded-lg px-2.5 py-2 text-left font-normal whitespace-normal"
            >
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-xs font-medium">
                  <FileText data-icon="inline-start" />
                  <span>{attachment.filename ?? t('composer.pastedText')}</span>
                </span>
                <span className="line-clamp-3 max-h-15 block overflow-hidden whitespace-pre-wrap break-words text-xs text-muted-foreground">
                  {attachment.text}
                </span>
                <span className="mt-1 block text-[10px] text-muted-foreground">
                  UTF-8 {formatPastedTextSize(attachment.byteSize)}
                </span>
              </span>
            </Button>
          </PastedTextPreview>
        )) : null}
        {!segments && text ? (
          <FileMentionContext.Provider value={mentionContext}>
            <div className="whitespace-pre-wrap break-words">
              {expandedSkill ? (
                <>
                  <SkillMentionChip name={expandedSkill.name} location={expandedSkill.location} opensSkill />
                  {expandedSkill.userMessage ? <span> {renderTextWithIssueChips(expandedSkill.userMessage)}</span> : null}
                </>
              ) : (
                renderUserText(text, true)
              )}
            </div>
          </FileMentionContext.Provider>
        ) : null}
      </BubbleContent>
    </Bubble>
  ) : null

  return (
    <Message align="end" className="group/user-message mb-4" data-turn-user="">
      <MessageContent className="w-fit max-w-9/10 gap-1.5">
        {hasPairedMedia ? (
          <UserMessageMediaStack>
            {imageGallery}
            {textBubble}
          </UserMessageMediaStack>
        ) : (
          <>
            {imageGallery}
            {textBubble}
          </>
        )}
        <UserMessageActions text={copyText} timestamp={message.timestamp} sessionId={sessionId} turnId={turnId} sessionActions={sessionActions} />
        <ImagePreview
          src={previewSrc}
          images={imageSrcs}
          initialIndex={previewIndex ?? 0}
          onClose={() => setPreviewIndex(null)}
        />
      </MessageContent>
    </Message>
  )
})

function AnswerImage({ src }: { src: string }) {
  const t = useT()
  const gallery = useContext(ImageGalleryContext)
  return (
    <ImageCopyContextMenu src={src}>
      <img
        className="my-1.5 block max-h-96 max-w-full cursor-zoom-in rounded-lg object-contain focus-visible:ring-(length:--focus-ring-width) focus-visible:ring-ring focus-visible:outline-none sm:max-w-lg"
        src={src}
        data-gallery-image-src={src}
        loading="lazy"
        decoding="async"
        role="button"
        tabIndex={0}
        aria-label={t('composer.previewImage')}
        onClick={(event) => gallery?.open(src, event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            gallery?.open(src, event.currentTarget)
          }
        }}
        alt=""
      />
    </ImageCopyContextMenu>
  )
}

export const Answer = memo(function Answer({
  blocks,
  errorMessage,
  streaming = false
}: {
  blocks: AnswerBlock[]
  errorMessage?: string
  streaming?: boolean
}) {
  const linkRenderer = useContext(MarkdownLinkContext)
  if (blocks.length === 0 && !errorMessage) return null
  const content = (
    <Message align="start" className="mb-4">
      <MessageContent className="w-fit max-w-9/10 gap-1.5 px-1">
        <ImageGalleryScope>
          {blocks.map((block, i) => {
            if (block.type === 'text') {
              return <MarkdownText key={i} text={block.text} streaming={streaming && i === blocks.length - 1} />
            }
            const src = turnImageSrc(block.image)
            return src ? <AnswerImage key={i} src={src} /> : null
          })}
          {errorMessage ? <div className="mt-1.5 text-xs text-destructive">{errorMessage}</div> : null}
        </ImageGalleryScope>
      </MessageContent>
    </Message>
  )
  return linkRenderer ? (
    content
  ) : (
    <MarkdownLinkContext.Provider value={MarkdownFileLink}>
      <MarkdownImageContext.Provider value={MarkdownChatImage}>
        <MarkdownInlineCodeContext.Provider value={MarkdownInlineCode}>
          {content}
        </MarkdownInlineCodeContext.Provider>
      </MarkdownImageContext.Provider>
    </MarkdownLinkContext.Provider>
  )
})
