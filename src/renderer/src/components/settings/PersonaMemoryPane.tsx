/** Built-in persona and memory settings. Tabs stay mounted to retain drafts. */
import { useEffect, useState } from 'react'
import { useT } from '../../hooks/useT'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs'
import type { PersonaMemoryTab } from './settings-search'
import { PersonaSettings } from './PersonaSettings'
import { MemorySettings } from './MemorySettings'
import { LongTermMemorySettings } from './LongTermMemorySettings'

export function PersonaMemoryPane({ onDirtyChange, onBusyChange, requestedTab }: {
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
  requestedTab?: { tab: PersonaMemoryTab; token: number } | null
}) {
  const t = useT()
  const [tab, setTab] = useState<string>(() => requestedTab?.tab ?? 'persona')
  const [actionsContainer, setActionsContainer] = useState<HTMLDivElement | null>(null)
  const [memoryActionsContainer, setMemoryActionsContainer] = useState<HTMLDivElement | null>(null)
  const [personaDirty, setPersonaDirty] = useState(false)
  const [personaBusy, setPersonaBusy] = useState(false)
  const [memoryBusy, setMemoryBusy] = useState(false)
  const [longTermBusy, setLongTermBusy] = useState(false)
  const [longTermDirty, setLongTermDirty] = useState(false)

  useEffect(() => {
    if (requestedTab) setTab(requestedTab.tab)
  }, [requestedTab])

  useEffect(() => { onDirtyChange?.(personaDirty || longTermDirty) }, [personaDirty, longTermDirty, onDirtyChange])
  useEffect(() => { onBusyChange?.(personaBusy || memoryBusy || longTermBusy) }, [personaBusy, memoryBusy, longTermBusy, onBusyChange])

  return <Tabs value={tab} onValueChange={setTab} className="gap-6">
    <div className="flex items-center justify-between gap-4">
      <TabsList>
        <TabsTrigger value="persona">{t('features.persona')}</TabsTrigger>
        <TabsTrigger value="memory">{t('longTerm.observational')}</TabsTrigger>
        <TabsTrigger value="long-term">{t('longTerm.title')}</TabsTrigger>
      </TabsList>
      <div ref={setActionsContainer} hidden={tab !== 'persona'} className={tab === 'persona' ? 'flex items-center gap-2' : 'hidden'} />
      <div ref={setMemoryActionsContainer} hidden={tab !== 'memory'} className={tab === 'memory' ? 'flex items-center gap-2' : 'hidden'} />
    </div>
    <TabsContent value="persona" forceMount className="flex flex-col gap-6 data-[state=inactive]:hidden">
      <PersonaSettings actionsContainer={actionsContainer} onDirtyChange={setPersonaDirty} onBusyChange={setPersonaBusy} />
    </TabsContent>
    <TabsContent value="memory" forceMount className="flex flex-col gap-6 data-[state=inactive]:hidden">
      <MemorySettings actionsContainer={memoryActionsContainer} onBusyChange={setMemoryBusy} />
    </TabsContent>
    <TabsContent value="long-term" forceMount className="flex flex-col gap-6 data-[state=inactive]:hidden">
      <LongTermMemorySettings onBusyChange={setLongTermBusy} onDirtyChange={setLongTermDirty} />
    </TabsContent>
  </Tabs>
}
