/** One-click built-in browser cache cleaner inside General Settings; preserves sign-ins and history. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { LoaderCircle, RotateCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useT } from '../../hooks/useT'
import { api } from '../../ipc/api'
import { formatBytes } from '../../lib/format'
import { failureMessage } from '../../lib/ipc-error'
import { Button } from '../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { SettingsCard, SettingsRow } from './SettingsFields'

export function BrowserCacheCard() {
  const t = useT()
  const available = typeof api?.browser?.getCacheStats === 'function' && typeof api?.browser?.clearCache === 'function'
  const [bytes, setBytes] = useState<number | null>(null)
  const [loading, setLoading] = useState(available)
  const [clearing, setClearing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  const requestId = useRef(0)

  const refresh = useCallback(async () => {
    if (!available) return
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const stats = await api.browser.getCacheStats()
      if (alive.current && requestId.current === id) setBytes(stats.bytes)
    } catch (cause) {
      if (alive.current && requestId.current === id) setError(failureMessage(cause))
    } finally {
      if (alive.current && requestId.current === id) setLoading(false)
    }
  }, [available])

  useEffect(() => {
    alive.current = true
    void refresh()
    return () => {
      alive.current = false
      requestId.current++
    }
  }, [refresh])

  if (!available) return null

  const clear = async () => {
    if (clearing) return
    const id = ++requestId.current
    setClearing(true)
    setError(null)
    try {
      const result = await api.browser.clearCache()
      if (!alive.current || requestId.current !== id) return
      setBytes(result.afterBytes)
      toast.success(
        result.freedBytes > 0
          ? t('settings.browserCacheCleared', { size: formatBytes(result.freedBytes) })
          : t('settings.browserCacheAlreadyEmpty')
      )
    } catch (cause) {
      if (alive.current && requestId.current === id) setError(failureMessage(cause))
    } finally {
      if (alive.current && requestId.current === id) setClearing(false)
    }
  }

  const description = loading && bytes === null
    ? t('settings.browserCacheLoading')
    : bytes !== null
      ? t('settings.browserCacheDescription', { size: formatBytes(bytes) })
      : t('settings.browserCacheUnavailable')

  return (
    <div>
      <p className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t('settings.storageSection')}
      </p>
      {error ? (
        <p role="alert" className="mb-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <SettingsCard>
        <SettingsRow title={t('settings.browserCacheTitle')} description={description}>
          <div className="flex items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('settings.browserCacheRefresh')}
                  disabled={loading || clearing}
                  onClick={() => void refresh()}
                >
                  <RotateCw className={loading ? 'animate-spin motion-reduce:animate-none' : undefined} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('settings.browserCacheRefresh')}</TooltipContent>
            </Tooltip>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={clearing}
              onClick={() => void clear()}
            >
              {clearing ? <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" /> : <Trash2 data-icon="inline-start" />}
              {t(clearing ? 'settings.browserCacheClearing' : 'settings.browserCacheClear')}
            </Button>
          </div>
        </SettingsRow>
      </SettingsCard>
    </div>
  )
}
