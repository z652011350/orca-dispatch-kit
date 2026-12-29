import type { OrcaWorkerApi } from 'orca/worker'
import { writeClipboard } from './clipboard.mjs'
import { messages, routingSummary } from './i18n'
import { piModels } from './pi-models'
import type { Locale, RoutingData } from './protocol'
import { catalogBytes, configPath, readConfig, replaceConfig } from './routing-files.mjs'
import { defaultRouting, slots, validRouting, type RoutingConfig } from './routing-schema'

function load(file: string) {
  const raw: unknown = readConfig(file)
  const config = raw === undefined ? defaultRouting() : validRouting(raw) ? raw : null
  return { config, saved: raw !== undefined }
}

export function getRouting(): RoutingData {
  const { path, file } = configPath()
  return { path, ...load(file), models: piModels(catalogBytes()), mirrored: true }
}

function validate(config: unknown): asserts config is RoutingConfig {
  if (!validRouting(config)) throw Object.assign(new Error('Invalid routing'), { code: 'invalid_params' })
}

export function registerRouting(orca: OrcaWorkerApi, locale: () => Locale) {
  async function save(config: RoutingConfig): Promise<RoutingData> {
    validate(config)
    const { file, path } = configPath()
    replaceConfig(file, config)
    // The file is authoritative. Keep only slot/agent metadata in plugin storage.
    const summary = slots.map((id) => {
      const { enabled, tiers, primary, fallback } = config.slots[id]
      return { id, enabled, tiers, primary: primary.agent, fallback: fallback.agent }
    })
    const mirrored = await orca.storage.set('routing.summary', summary).then(
      () => true,
      () => false
    )
    return { path, config, saved: true, models: piModels(catalogBytes()), mirrored }
  }
  orca.panels.handle('watchtower.getRouting', getRouting)
  orca.panels.handle('watchtower.saveRouting', ({ config, previous }) => {
    validate(previous)
    if (JSON.stringify(load(configPath().file).config) !== JSON.stringify(previous)) {
      throw Object.assign(new Error('Routing changed'), { code: 'conflict' })
    }
    return save(config)
  })
  orca.panels.handle('watchtower.resetRouting', () => save(defaultRouting()))
  orca.panels.handle('watchtower.copyRouting', (config) => {
    validate(config)
    const command = routingSummary(messages[locale()], config)
    return { command, copied: writeClipboard(command) }
  })
}
