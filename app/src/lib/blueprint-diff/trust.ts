/**
 * Reading a Blueprint starts Unreal Engine on the repository's project, which
 * runs the project's own code (Python startup scripts, plugins, game modules).
 * That only happens for repositories the user has said they trust.
 */
const trustedRepositoriesKey = 'blueprint-diff-trusted-repositories'

function normalize(path: string): string {
  return path.replace(/[\\/]+$/, '').toLowerCase()
}

function readTrusted(): ReadonlyArray<string> {
  try {
    const value = JSON.parse(
      localStorage.getItem(trustedRepositoriesKey) ?? '[]'
    )
    return Array.isArray(value) ? value.filter(v => typeof v === 'string') : []
  } catch {
    return []
  }
}

/** Whether the user allowed Unreal Engine to run on this repository's project */
export function isRepositoryTrusted(repositoryPath: string): boolean {
  return readTrusted().includes(normalize(repositoryPath))
}

/** Remembers that the user allowed Unreal Engine to run on this repository */
export function trustRepository(repositoryPath: string): void {
  const path = normalize(repositoryPath)
  const trusted = readTrusted()
  if (!trusted.includes(path)) {
    localStorage.setItem(
      trustedRepositoriesKey,
      JSON.stringify([...trusted, path])
    )
  }
}
