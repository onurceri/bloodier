import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const DEFAULT_REPO = 'anomalyco/blood'

export type ReleaseInfo = {
  tag: string
  version: string
  htmlUrl: string
  assets: Map<string, string>
}

/** Extracts `X.Y.Z` from strings like `v0.0.24` or `blood 0.0.24 (store vintage ...)`. */
export function parseVersion(text: string): string | undefined {
  return /\bv?(\d+\.\d+\.\d+)\b/.exec(text)?.[1]
}

/** Compares two `X.Y.Z` versions: -1 if a < b, 0 if equal, 1 if a > b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1
  }
  return 0
}

/** Maps a host `(platform, arch)` to the official Blood release asset filename. */
export function platformAsset(version: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | undefined {
  if (platform === 'darwin' && arch === 'arm64') return `blood-${version}-macos-arm64.tar.gz`
  if (platform === 'linux' && arch === 'x64') return `blood-${version}-linux-x86_64.tar.gz`
  if (platform === 'linux' && arch === 'arm64') return `blood-${version}-linux-arm64.tar.gz`
  if (platform === 'win32' && arch === 'x64') return `blood-${version}-windows-x86_64.zip`
  return undefined
}

/** Parses `SHA256SUMS.txt` fail-closed: rejects malformed lines or conflicting duplicates. */
export function parseChecksums(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)$/.exec(line)
    if (!m) throw new Error(`Malformed checksum line: ${line}`)
    const hash = m[1].toLowerCase(), file = m[2]
    if (out.has(file) && out.get(file) !== hash) throw new Error(`Conflicting checksum for ${file}`)
    out.set(file, hash)
  }
  return out
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(filePath), hash)
  return hash.digest('hex')
}

export function parseRelease(json: any): ReleaseInfo {
  const tag = String(json?.tag_name ?? '')
  const version = parseVersion(tag)
  if (!version || !Array.isArray(json?.assets)) throw new Error('Unexpected GitHub release payload.')
  const assets = new Map<string, string>()
  for (const a of json.assets) {
    if (typeof a?.name === 'string' && typeof a?.browser_download_url === 'string') assets.set(a.name, a.browser_download_url)
  }
  return { tag, version, htmlUrl: String(json.html_url ?? ''), assets }
}

const ALL_ASSETS = (v: string) => [
  `blood-${v}-macos-arm64.tar.gz`,
  `blood-${v}-linux-x86_64.tar.gz`,
  `blood-${v}-linux-arm64.tar.gz`,
  `blood-${v}-windows-x86_64.zip`,
  'SHA256SUMS.txt',
]

/** Builds release metadata from a tag when the REST API is rate-limited. */
export function releaseFromTag(repo: string, tag: string): ReleaseInfo {
  const version = parseVersion(tag)
  if (!version) throw new Error(`Invalid release tag: ${tag}`)
  const base = `https://github.com/${repo}/releases/download/${tag}`
  return {
    tag,
    version,
    htmlUrl: `https://github.com/${repo}/releases/tag/${tag}`,
    assets: new Map(ALL_ASSETS(version).map(name => [name, `${base}/${name}`])),
  }
}

/** Fetches the latest release metadata from GitHub, falling back to the releases redirect when rate-limited. */
export async function fetchLatestRelease(repo = DEFAULT_REPO, signal?: AbortSignal): Promise<ReleaseInfo> {
  const headers = { 'User-Agent': 'bloodier', Accept: 'application/vnd.github+json' }
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers, signal })
  if (res.ok) return parseRelease(await res.json())
  const redirect = await fetch(`https://github.com/${repo}/releases/latest`, { headers: { 'User-Agent': 'bloodier' }, redirect: 'manual', signal })
  const location = redirect.headers.get('location') ?? redirect.url
  const tag = /\/releases\/tag\/([^/?#]+)/.exec(location)?.[1]
  if (tag) return releaseFromTag(repo, tag)
  throw new Error(`GitHub releases request failed (${res.status}).`)
}

export async function downloadToFile(url: string, destPath: string, signal?: AbortSignal, onProgress?: (received: number, total: number) => void): Promise<void> {
  const res = await fetch(url, { headers: { 'User-Agent': 'bloodier' }, signal })
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`)
  const total = Number(res.headers.get('content-length') ?? 0)
  let received = 0
  const out = createWriteStream(destPath)
  const readable = Readable.fromWeb(res.body as any)
  if (onProgress) readable.on('data', (chunk: Buffer) => { received += chunk.length; onProgress(received, total) })
  await pipeline(readable, out)
}

function runCommand(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', d => { err += d })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}: ${err.trim()}`)))
  })
}

function replaceSymlink(linkPath: string, target: string, type?: 'junction') {
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink() || st.isFile()) unlinkSync(linkPath)
    else throw new Error(`Refusing to overwrite directory at ${linkPath}`)
  } catch (e: any) {
    if (e?.code !== 'ENOENT') throw e
  }
  symlinkSync(target, linkPath, type)
}

/** Verifies SHA-256, extracts a Blood release archive, and installs it under `rootDir` (default `~/.blood`). */
export async function installFromArchive(opts: {
  version: string
  archivePath: string
  expectedSha256: string
  rootDir: string
  platform?: NodeJS.Platform
}): Promise<string> {
  const { version, archivePath, expectedSha256, rootDir, platform = process.platform } = opts
  const actual = await sha256File(archivePath)
  if (actual !== expectedSha256.toLowerCase()) {
    throw new Error(`SHA-256 mismatch: expected ${expectedSha256}, got ${actual}`)
  }
  const toolchainsDir = join(rootDir, 'toolchains')
  const binDir = join(rootDir, 'bin')
  mkdirSync(toolchainsDir, { recursive: true })
  if (platform !== 'win32') mkdirSync(binDir, { recursive: true })

  const staging = mkdtempSync(join(toolchainsDir, `.stage-${version}-`))
  try {
    if (archivePath.endsWith('.zip')) {
      if (process.platform === 'win32') await runCommand('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${staging.replace(/'/g, "''")}' -Force`])
      else await runCommand('unzip', ['-q', archivePath, '-d', staging])
    } else {
      await runCommand('tar', ['-xzf', archivePath, '-C', staging])
    }
    // Archives may contain a single top-level folder or unpack files directly.
    const entries = readdirSync(staging)
    const exeName = platform === 'win32' ? 'blood.exe' : 'blood'
    const extractedRoot = existsSync(join(staging, exeName))
      ? staging
      : entries.length === 1 && existsSync(join(staging, entries[0], exeName))
        ? join(staging, entries[0])
        : undefined
    if (!extractedRoot) throw new Error(`Archive did not contain ${exeName}.`)

    const targetDir = join(toolchainsDir, `v${version}`)
    rmSync(targetDir, { recursive: true, force: true })
    renameSync(extractedRoot, targetDir)
    rmSync(staging, { recursive: true, force: true })

    // A junction needs no rights to create, unlike a symbolic link; only Windows tells them apart.
    if (platform === 'win32') {
      replaceSymlink(join(rootDir, 'default'), targetDir, 'junction')
      return join(rootDir, 'default', exeName)
    }
    replaceSymlink(join(rootDir, 'default'), join('toolchains', `v${version}`))
    const binPath = join(binDir, exeName)
    replaceSymlink(binPath, join('..', 'default', exeName))
    if (existsSync(join(targetDir, 'blood-dev'))) replaceSymlink(join(binDir, 'blood-dev'), join('..', 'default', 'blood-dev'))
    return binPath
  } catch (e) {
    rmSync(staging, { recursive: true, force: true })
    throw e
  }
}

/** Downloads, verifies, and installs the given Blood release into `rootDir`. */
export async function installRelease(
  release: ReleaseInfo,
  rootDir: string,
  signal?: AbortSignal,
  onProgress?: (stage: string, received?: number, total?: number) => void,
): Promise<string> {
  const assetName = platformAsset(release.version)
  if (!assetName) throw new Error(`No prebuilt Blood toolchain for ${process.platform}/${process.arch}.`)
  const archiveUrl = release.assets.get(assetName)
  const sumsUrl = release.assets.get('SHA256SUMS.txt')
  if (!archiveUrl || !sumsUrl) throw new Error(`Release ${release.tag} is missing ${!archiveUrl ? assetName : 'SHA256SUMS.txt'}.`)

  const tempDir = mkdtempSync(join(tmpdir(), 'bloodier-install-'))
  try {
    onProgress?.('Fetching checksums')
    const sumsRes = await fetch(sumsUrl, { headers: { 'User-Agent': 'bloodier' }, signal })
    if (!sumsRes.ok) throw new Error(`Failed to fetch SHA256SUMS.txt (${sumsRes.status}).`)
    const expected = parseChecksums(await sumsRes.text()).get(assetName)
    if (!expected) throw new Error(`SHA256SUMS.txt has no entry for ${assetName}.`)

    const archivePath = join(tempDir, assetName)
    onProgress?.(`Downloading ${assetName}`)
    await downloadToFile(archiveUrl, archivePath, signal, (received, total) => onProgress?.(`Downloading ${assetName}`, received, total))

    onProgress?.('Verifying and installing')
    return await installFromArchive({ version: release.version, archivePath, expectedSha256: expected, rootDir })
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}
