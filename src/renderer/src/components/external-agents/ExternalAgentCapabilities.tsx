/** Read-only popover inspecting an external CLI agent's own slash commands/skills and MCP servers. */
import { useEffect, useState } from 'react'
import { Blocks, LoaderCircle, RotateCw, SquareTerminal, Terminal, Webhook } from 'lucide-react'
import { api } from '../../ipc/api'
import type {
  ExternalAgentCommand,
  ExternalAgentEnvironmentInfo,
  ExternalAgentProviderId
} from '../../ipc/api'
import { useT } from '../../hooks/useT'
import { failureMessage } from '../../lib/ipc-error'
import { cn, popoverScroll } from '../../lib/utils'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { InputGroupButton } from '../ui/input-group'
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '../ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

export function ExternalAgentCapabilities({
  provider,
  commands,
  canOpenTerminal,
  onInsertCommand,
  onSwitchToTerminal
}: {
  provider: ExternalAgentProviderId
  commands: ExternalAgentCommand[]
  canOpenTerminal: boolean
  onInsertCommand: (commandName: string) => void
  onSwitchToTerminal?: () => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'commands' | 'mcp'>('commands')
  const [envInfo, setEnvInfo] = useState<ExternalAgentEnvironmentInfo | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refreshEnv = async () => {
    setLoading(true)
    setError(null)
    try {
      const info = await api.externalAgents.inspectEnvironment(provider)
      setEnvInfo(info)
      if (info.error) setError(info.error)
    } catch (cause) {
      setError(failureMessage(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open || tab !== 'mcp' || envInfo !== null || loading) return
    void refreshEnv()
  }, [open, tab])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <InputGroupButton size="icon-xs" variant="ghost" aria-label={t('externalAgents.capabilities')}>
              <Blocks />
            </InputGroupButton>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open ? <TooltipContent>{t('externalAgents.capabilities')}</TooltipContent> : null}
      </Tooltip>
      <PopoverContent align="start" side="top" className="flex w-80 flex-col gap-3 p-3">
        <PopoverHeader className="flex-row items-center justify-between">
          <PopoverTitle className="text-xs">{t('externalAgents.capabilities')}</PopoverTitle>
          {tab === 'mcp' ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t('common.refresh')}
              disabled={loading}
              onClick={() => void refreshEnv()}
            >
              <RotateCw className={cn(loading && 'animate-spin')} />
            </Button>
          ) : null}
        </PopoverHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as 'commands' | 'mcp')} className="gap-2.5">
          <TabsList className="w-full">
            <TabsTrigger value="commands" className="flex-1 text-xs">
              <Terminal />
              <span>{t('externalAgents.commandsTab')}</span>
              {commands.length > 0 ? (
                <span className="text-[11px] text-muted-foreground tabular-nums">{commands.length}</span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="mcp" className="flex-1 text-xs">
              <Webhook />
              <span>MCP</span>
              {envInfo && envInfo.mcpServers.length > 0 ? (
                <span className="text-[11px] text-muted-foreground tabular-nums">{envInfo.mcpServers.length}</span>
              ) : null}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="commands" className={cn('max-h-60 overflow-y-auto', popoverScroll)}>
            {commands.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">{t('externalAgents.commandsEmpty')}</p>
            ) : (
              <div className="flex flex-col gap-1">
                {commands.map((cmd) => (
                  <button
                    key={cmd.name}
                    type="button"
                    className="flex flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60"
                    onClick={() => {
                      onInsertCommand(cmd.name)
                      setOpen(false)
                    }}
                  >
                    <span className="font-mono text-xs font-medium">/{cmd.name}</span>
                    {cmd.description ? (
                      <span className="line-clamp-2 text-[11px] text-muted-foreground">{cmd.description}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="mcp" className="flex flex-col gap-2">
            <div className={cn('max-h-56 overflow-y-auto', popoverScroll)}>
              {loading && !envInfo ? (
                <div className="flex items-center justify-center gap-1.5 py-4 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  <span>{t('externalAgents.mcpLoading')}</span>
                </div>
              ) : error ? (
                <p role="alert" className="px-1 py-2 text-xs text-destructive">{error}</p>
              ) : !envInfo || envInfo.mcpServers.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">{t('externalAgents.mcpEmpty')}</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {envInfo.mcpServers.map((server) => (
                    <div
                      key={server.name}
                      className="flex flex-col gap-0.5 rounded-lg border border-glass-border bg-glass-composer-background/40 px-2.5 py-1.5 solid:border-border solid:bg-muted/30"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium">{server.name}</span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{server.type}</Badge>
                          <Badge
                            variant={server.status.toLowerCase() === 'enabled' ? 'secondary' : 'outline'}
                            className="h-4 px-1.5 text-[10px]"
                          >
                            {server.status}
                          </Badge>
                        </div>
                      </div>
                      <span className="truncate font-mono text-[11px] text-muted-foreground" title={server.target}>
                        {server.target}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {canOpenTerminal && onSwitchToTerminal ? (
              <Button
                size="xs"
                variant="outline"
                className="w-full"
                onClick={() => {
                  setOpen(false)
                  onSwitchToTerminal()
                }}
              >
                <SquareTerminal data-icon="inline-start" />
                {t('externalAgents.manageInTerminal')}
              </Button>
            ) : null}
          </TabsContent>
        </Tabs>
      </PopoverContent>
    </Popover>
  )
}
