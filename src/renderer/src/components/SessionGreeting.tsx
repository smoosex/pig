import { useEffect } from 'react'
import { loadWenkaiFont } from '../lib/lazy-assets'
import { cn } from '../lib/utils'
import { useT } from '../hooks/useT'
import { PigIcon } from './PigIcon'
import { Empty } from './ui/empty'

export function SessionGreeting({ className }: { className?: string }) {
  const t = useT()
  useEffect(() => {
    loadWenkaiFont()
  }, [])
  return (
    <Empty className={cn('min-h-0 flex-1 gap-6', className)}>
      <PigIcon className="size-12" />
      <p className="max-w-xl font-wenkai text-xl text-foreground">{t('app.greeting')}</p>
    </Empty>
  )
}
