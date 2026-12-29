/**
 * Mobile / Remote Gateway settings pane: toggle remote server, keep-awake, host name,
 * one-time QR pairing code display, and paired-device revocation.
 */
import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { Check, Copy, QrCode, RefreshCw, Smartphone, Trash2, Wifi } from 'lucide-react'
import { toast } from 'sonner'
import type { RemoteDeviceInfo, RemoteStatus } from '../../../../shared/remote-protocol'
import { api } from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '../ui/alert-dialog'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { SettingsCard, SettingsCardSkeleton, SettingsRow } from './SettingsFields'

function QrSvg({ value }: { value: string }) {
  const { size, path } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' })
    const count = qr.modules.size
    const data = qr.modules.data
    let d = ''
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        if (data[y * count + x]) {
          d += `M${x},${y}h1v1h-1z`
        }
      }
    }
    return { size: count, path: d }
  }, [value])

  return (
    <div
      className="inline-flex rounded-xl border border-foreground/15 bg-background p-3.5 text-foreground dark:bg-foreground dark:text-background"
      data-remote-qr
    >
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={196}
        height={196}
        shapeRendering="crispEdges"
        aria-label="Pairing QR code"
      >
        <path d={path} fill="currentColor" />
      </svg>
    </div>
  )
}

function formatCountdown(expiresAt: number, now: number): string {
  const remainingSec = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const mins = Math.floor(remainingSec / 60)
  const secs = remainingSec % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

function formatTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return ''
  }
}

export function RemotePane({ active = true }: { active?: boolean }) {
  const t = useT()
  const [status, setStatus] = useState<RemoteStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [hostNameDraft, setHostNameDraft] = useState('')
  const [copiedUri, setCopiedUri] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [revokeTarget, setRevokeTarget] = useState<RemoteDeviceInfo | null>(null)

  useEffect(() => {
    if (!active) return
    let alive = true
    setLoading(true)
    void api.remote.getStatus()
      .then((next) => {
        if (!alive) return
        setStatus(next)
        setHostNameDraft(next.hostName)
      })
      .catch((error) => {
        if (!alive) return
        toast.error(failureMessage(error))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })

    const unsubscribe = api.remote.onStatusChanged((next) => {
      if (!alive) return
      setStatus(next)
      setHostNameDraft((prev) => (prev ? prev : next.hostName))
    })
    return () => {
      alive = false
      unsubscribe()
    }
  }, [active])

  const activePairing = status?.activePairing ?? null
  useEffect(() => {
    if (!activePairing) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [activePairing?.pairId])

  const runMutation = async (fn: () => Promise<RemoteStatus>) => {
    if (busy) return
    setBusy(true)
    try {
      const next = await fn()
      setStatus(next)
      setHostNameDraft(next.hostName)
    } catch (error) {
      toast.error(failureMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const startPairing = async () => {
    if (busy) return
    setBusy(true)
    try {
      await api.remote.createPairing()
      const next = await api.remote.getStatus()
      setStatus(next)
      setHostNameDraft(next.hostName)
    } catch (error) {
      toast.error(failureMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const copyPairingUri = async () => {
    if (!activePairing) return
    try {
      await navigator.clipboard.writeText(activePairing.uri)
      setCopiedUri(true)
      toast.success(t('remote.pairCopied'))
      setTimeout(() => setCopiedUri(false), 1800)
    } catch (error) {
      toast.error(failureMessage(error))
    }
  }

  const confirmRevoke = async () => {
    if (!revokeTarget || busy) return
    const targetId = revokeTarget.deviceId
    await runMutation(() => api.remote.revokeDevice(targetId))
    setRevokeTarget(null)
  }

  if (loading && !status) {
    return <SettingsCardSkeleton rows={3} label={t('remote.title')} />
  }

  if (!status) return null

  const hostNameDirty = hostNameDraft.trim().length > 0 && hostNameDraft.trim() !== status.hostName

  return (
    <div className="flex flex-col gap-6">
      <SettingsCard>
        <SettingsRow
          title={t('remote.enabled')}
          description={t('remote.enabledDescription')}
        >
          <div className="flex items-center gap-3">
            <Badge variant={status.running ? 'secondary' : 'outline'}>
              {status.running
                ? t('remote.statusRunning', { port: String(status.port) })
                : t('remote.statusStopped')}
            </Badge>
            <Switch
              checked={status.enabled}
              disabled={busy}
              aria-label={t('remote.enabled')}
              onCheckedChange={(enabled) => void runMutation(() => api.remote.updateSettings({ enabled }))}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={t('remote.keepAwake')}
          description={t('remote.keepAwakeDescription')}
        >
          <Switch
            checked={status.keepAwake}
            disabled={busy || !status.enabled}
            aria-label={t('remote.keepAwake')}
            onCheckedChange={(keepAwake) => void runMutation(() => api.remote.updateSettings({ keepAwake }))}
          />
        </SettingsRow>

        <SettingsRow
          title={t('remote.hostName')}
          description={t('remote.hostNameDescription')}
        >
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (!hostNameDirty) return
              void runMutation(() => api.remote.updateSettings({ hostName: hostNameDraft.trim() }))
            }}
          >
            <Input
              value={hostNameDraft}
              disabled={busy}
              maxLength={64}
              className="h-8 w-44 text-sm"
              aria-label={t('remote.hostName')}
              onChange={(e) => setHostNameDraft(e.target.value)}
            />
            {hostNameDirty ? (
              <Button type="submit" size="sm" disabled={busy}>
                {t('remote.hostNameSave')}
              </Button>
            ) : null}
          </form>
        </SettingsRow>

        {status.running ? (
          <div className="flex flex-col gap-1.5 px-4 py-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Wifi className="size-3.5" />
              <span>{t('remote.endpoints')}</span>
            </div>
            {status.endpoints.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {status.endpoints.map((ep) => (
                  <code
                    key={ep}
                    className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-foreground/85"
                  >
                    {ep}
                  </code>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t('remote.endpointsEmpty')}</p>
            )}
          </div>
        ) : null}
      </SettingsCard>

      <div className="flex flex-col gap-2">
        <h2 className="px-1 text-xs font-medium text-muted-foreground">{t('remote.pairSection')}</h2>
        <SettingsCard>
          <SettingsRow
            title={t('remote.pairTitle')}
            description={t('remote.pairDescription')}
          >
            {activePairing ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void startPairing()}
                >
                  <RefreshCw className="mr-1.5 size-3.5" />
                  {t('remote.pairRefresh')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void runMutation(() => api.remote.cancelPairing())}
                >
                  {t('remote.pairCancel')}
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void startPairing()}
              >
                <QrCode className="mr-1.5 size-3.5" />
                {t('remote.pairStart')}
              </Button>
            )}
          </SettingsRow>

          {activePairing ? (
            <div className="flex flex-col items-center gap-4 px-4 py-5 sm:flex-row sm:items-start">
              <QrSvg value={activePairing.uri} />
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t('remote.pairHint')}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">
                    {t('remote.pairExpiresIn', { time: formatCountdown(activePairing.expiresAt, now) })}
                  </Badge>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void copyPairingUri()}
                  >
                    {copiedUri ? <Check className="mr-1.5 size-3.5" /> : <Copy className="mr-1.5 size-3.5" />}
                    {t('remote.pairCopyUri')}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </SettingsCard>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="px-1 text-xs font-medium text-muted-foreground">{t('remote.devicesTitle')}</h2>
        <SettingsCard>
          {status.devices.length === 0 ? (
            <div className="px-4 py-5 text-center text-xs text-muted-foreground">
              {t('remote.devicesEmpty')}
            </div>
          ) : (
            status.devices.map((device) => (
              <div key={device.deviceId} className="flex items-center gap-4 px-4 py-3">
                <Smartphone className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{device.deviceName}</span>
                    <Badge variant={device.connected ? 'default' : 'outline'}>
                      {device.connected ? t('remote.deviceConnected') : t('remote.deviceOffline')}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t('remote.devicePairedAt', { time: formatTimestamp(device.pairedAt) })}
                    {' · '}
                    {t('remote.deviceLastSeen', { time: formatTimestamp(device.lastSeenAt) })}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  className="text-destructive hover:text-destructive"
                  onClick={() => setRevokeTarget(device)}
                >
                  <Trash2 className="mr-1 size-3.5" />
                  {t('remote.revoke')}
                </Button>
              </div>
            ))
          )}
        </SettingsCard>
      </div>

      <AlertDialog open={revokeTarget !== null} onOpenChange={(open) => { if (!open && !busy) setRevokeTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('remote.revokeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('remote.revokeDescription', { name: revokeTarget?.deviceName ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('remote.revokeCancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault()
                void confirmRevoke()
              }}
            >
              {t('remote.revokeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
