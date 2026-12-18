/** Quit must not initialize Bot or its SDK/model dependencies when it has never been used. */
let stop: () => Promise<unknown> = async () => {}
let isRunning: () => boolean = () => false
let activeSessionId: string | null = null
export function registerBotShutdown(handler: () => Promise<unknown>): void { stop = handler }
export async function shutdownBotService(): Promise<void> { await stop() }
export function registerBotRunningCheck(handler: () => boolean): void { isRunning = handler }
export function isBotMainRunning(): boolean { return isRunning() }
export function setCurrentBotSessionId(sessionId: string | null): void { activeSessionId = sessionId }
export function currentBotSessionId(): string | null { return activeSessionId }
