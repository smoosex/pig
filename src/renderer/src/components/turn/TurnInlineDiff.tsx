import { Virtualizer } from '@pierre/diffs/react'
import type { FileChangeOperation } from '../../ipc/api'
import { cn } from '../../lib/utils'
import { FileOperationDiffs } from '../diff/FileOperationDiffs'
import { glassCodeSurface } from '../HighlightedCode'

export default function TurnInlineDiff({
  shown,
  operations
}: {
  shown: string
  operations: FileChangeOperation[]
}) {
  return (
    <div className={cn('glass-code-surface overflow-hidden [--diffs-gap-block:0px]', glassCodeSurface)}>
      <Virtualizer className="max-h-80 overflow-auto">
        <FileOperationDiffs path={shown} operations={operations} />
      </Virtualizer>
    </div>
  )
}
