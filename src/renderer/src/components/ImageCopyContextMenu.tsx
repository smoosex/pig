/** Right-click context menu for copying sent and returned chat images to the system clipboard. */
import { useRef, type ReactElement } from 'react'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { useT } from '../hooks/useT'
import { copyImageToClipboard } from '../lib/image-clipboard'
import { failureMessage } from '../lib/ipc-error'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from './ui/context-menu'

export function ImageCopyContextMenu({
  src,
  children
}: {
  src: string
  children: ReactElement
}) {
  const t = useT()
  const imgRef = useRef<HTMLImageElement | null>(null)

  const handleCopy = async () => {
    try {
      await copyImageToClipboard(src, imgRef.current)
      toast.success(t('common.copied'))
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={(event) => {
          const target = event.currentTarget
          imgRef.current = target instanceof HTMLImageElement ? target : target.querySelector('img')
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem data-image-context-copy onSelect={() => void handleCopy()}>
          <Copy className="size-3.5 text-muted-foreground" />
          {t('common.copyImage')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
