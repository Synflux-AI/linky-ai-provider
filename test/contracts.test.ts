import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import {
  AI_PROVIDER_API_ENDPOINTS,
  AI_PROVIDER_ERROR_CODES,
  AI_PROVIDER_UI_INVARIANTS,
} from '../src/contracts/index.js'

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else out.push(full)
  }
  return out
}

describe('contracts and package hygiene', () => {
  it('exposes contract registry and markdown docs', () => {
    expect(AI_PROVIDER_API_ENDPOINTS.length).toBeGreaterThanOrEqual(14)
    const paths = AI_PROVIDER_API_ENDPOINTS.map((e) => `${e.method} ${e.path}`)
    expect(paths).toContain('POST /models/discover')
    expect(paths).toContain('POST /test')
    expect(paths).toContain('GET /usage')
    expect(AI_PROVIDER_ERROR_CODES).toContain('INVALID_URL')
    expect(AI_PROVIDER_ERROR_CODES).toContain('UPSTREAM_ERROR')
    expect(AI_PROVIDER_UI_INVARIANTS.length).toBeGreaterThanOrEqual(6)
    expect(existsSync(join(process.cwd(), 'contracts', 'README.md'))).toBe(true)
    expect(existsSync(join(process.cwd(), 'contracts', 'api.md'))).toBe(true)
  })

  it('keeps zero runtime dependencies and zero node built-in imports in dist/', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      exports: Record<string, string | { types: string; default: string }>
    }
    expect(pkg.dependencies).toBeUndefined()

    const distFiles = walkFiles(join(process.cwd(), 'dist'))
    expect(distFiles.length).toBeGreaterThan(0)
    for (const file of distFiles.filter((f) => f.endsWith('.js'))) {
      const content = readFileSync(file, 'utf8')
      expect(content).not.toMatch(/from\s+['"]node:/)
      expect(content).not.toMatch(/require\(['"]node:/)
    }

    for (const [subpath, target] of Object.entries(pkg.exports)) {
      if (subpath.includes('*')) continue
      if (typeof target === 'string') {
        expect(existsSync(join(process.cwd(), target)), `missing export target ${target}`).toBe(true)
      } else {
        expect(existsSync(join(process.cwd(), target.default)), `missing ${target.default}`).toBe(true)
        expect(existsSync(join(process.cwd(), target.types)), `missing ${target.types}`).toBe(true)
      }
    }
  })
})
