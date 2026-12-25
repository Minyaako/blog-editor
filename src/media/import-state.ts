export type ImportPhase = 'idle' | 'preparing' | 'committing' | 'confirming' | 'success' | 'error'

export interface ImportState {
  phase: ImportPhase
  message: string
  mediaId?: string
  errorCode?: string
}
export const initialImportState: ImportState = { phase: 'idle', message: 'Ready to import reviewed media.' }

export function importState(phase: ImportPhase, message: string, details: Partial<ImportState> = {}): ImportState {
  return { phase, message, ...details }
}
