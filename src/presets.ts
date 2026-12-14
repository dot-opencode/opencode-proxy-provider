import { existsSync } from "node:fs"
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import shared from "../presets.json" with { type: "json" }

type Presets = Record<string, Record<string, unknown>>
export type Shared = { presets?: Presets; council?: { presets?: Presets } }

export const SHARED = shared as Shared
export const PRESETS = SHARED.presets ?? {}
export const COUNCIL_PRESETS = SHARED.council?.presets ?? {}

const FILES = ["oh-my-opencode-slim.jsonc", "oh-my-opencode-slim.json"]
type Env = Record<string, string | undefined>
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v)

export function userConfigDir(env: Env = process.env): string {
  if (env.OPENCODE_CONFIG_DIR) return env.OPENCODE_CONFIG_DIR
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "opencode")
  return join(homedir(), ".config", "opencode")
}

/** The user slim config; a new `oh-my-opencode-slim.json` when none exists. */
export function slimConfigPath(env: Env = process.env): string {
  const dir = userConfigDir(env)
  return FILES.map((f) => join(dir, f)).find((p) => existsSync(p)) ?? join(dir, FILES[1]!)
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x))

/** Updated entries as `name` for agent presets and `council.name` for council presets. */
export type SyncResult = { path: string; updated: string[] }

/**
 * Writes the shared agent presets and council presets into the user's slim config,
 * replacing presets with the same name and leaving everything else (other presets,
 * "preset", council "default_preset", comments) untouched.
 * The file is rewritten only when something changed.
 */
export async function syncPresets(source: Shared = SHARED, env: Env = process.env): Promise<SyncResult> {
  const path = slimConfigPath(env)
  const original = existsSync(path) ? await readFile(path, "utf8") : "{}\n"
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : ""
  let body = bom ? original.slice(1) : original

  const errors: ParseError[] = []
  const data = parse(body, errors, { allowTrailingComma: true, disallowComments: false })
  if (errors.length || !isObj(data)) throw new Error(`Cannot parse ${path}; leaving it unchanged`)

  const groups: { jsonPath: string[]; label: string; current: unknown; wanted: Presets }[] = [
    { jsonPath: ["presets"], label: "", current: data.presets, wanted: source.presets ?? {} },
    { jsonPath: ["council", "presets"], label: "council.", current: data.council?.presets, wanted: source.council?.presets ?? {} },
  ]
  const edits = groups.flatMap(({ jsonPath, label, current, wanted }) => {
    const have = isObj(current) ? current : {}
    return Object.keys(wanted)
      .filter((name) => canonical(have[name]) !== canonical(wanted[name]))
      .map((name) => ({ path: [...jsonPath, name], label: label + name, value: wanted[name] }))
  })
  const updated = edits.map((e) => e.label)
  if (!edits.length) return { path, updated }

  const formattingOptions = { insertSpaces: true, tabSize: 2, eol: body.includes("\r\n") ? "\r\n" : "\n" }
  for (const e of edits) body = applyEdits(body, modify(body, e.path, e.value, { formattingOptions }))

  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(tmp, bom + body, "utf8")
    await rename(tmp, path)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
  return { path, updated }
}
