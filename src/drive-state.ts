export interface DriveAccount { sub: string; email: string }

export interface DriveCopy {
  id: string
  createdTime: string
  parents: string[]
}

export interface DriveUpload {
  id: string
  parents: string[]
  revision: string | null
  queued: string | null
  backup: string
}

export interface DriveState {
  enabled: boolean
  account: DriveAccount | null
  revision: string | null
  queued: string | null
  baseIds: string[]
  lastBackup: { id: string; date: string; revision: string | null } | null
  upload: DriveUpload | null
}

export const initialDriveState: DriveState = {
  enabled: false, account: null, revision: null, queued: null, baseIds: [], lastBackup: null, upload: null,
}

export function driveHeads(copies: DriveCopy[]) {
  const parents = new Set(copies.flatMap(copy => copy.parents))
  return copies.filter(copy => !parents.has(copy.id)).map(copy => copy.id).sort()
}

export function sameHeads(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}
