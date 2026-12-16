/**
 * Tests for AnkerGames website adapter
 */

import { AnkerGamesAdapter } from '../../electron/engine/adapters/ankergames'
import { adapters } from '../../electron/engine/adapters'

describe('AnkerGames Adapter', () => {
  const adapter = new AnkerGamesAdapter()

  test('correctly identifies AnkerGames domains', () => {
    expect(adapter.canHandle('https://ankergames.net/cyberpunk-2077')).toBe(true)
    expect(adapter.canHandle('https://www.ankergames.net/game/baldurs-gate-3/')).toBe(true)
    expect(adapter.canHandle('https://anker-games.com/elden-ring')).toBe(true)
    expect(adapter.canHandle('https://example.com/games/elden-ring.zip')).toBe(false)
  })

  test('can be discovered via adapter registry', () => {
    const found = adapters.findAdapter('https://ankergames.net/stellar-blade')
    expect(found).toBeDefined()
    expect(found?.id).toBe('ankergames')
  })

  test('resolves non-adapter direct archive URL properly and rejects unsupported .acpkg', async () => {
    const res = await adapters.resolveUrl('https://downloads.example.com/files/game.zip')
    expect(res.isSupported).toBe(true)
    expect(res.directDownloadUrl).toBe('https://downloads.example.com/files/game.zip')
    expect(res.requiresBrowser).toBe(false)

    const acpkgRes = await adapters.resolveUrl('https://downloads.example.com/files/game.acpkg')
    expect(acpkgRes.isSupported).toBe(false)
    expect(acpkgRes.message).toContain('.acpkg')
  })

  test('resolves dlproxy CDN download links directly without requiring browser', async () => {
    const dlUrl = 'https://tunnel5.dlproxy.uk/download/2DHea4yPHtQN5-oEoj-vugp7QeMxH5TvlZjIr?sig=DX-QLTIp5U'
    expect(adapter.canHandle(dlUrl)).toBe(false) // Not an HTML article page
    const res = await adapters.resolveUrl(dlUrl)
    expect(res.isSupported).toBe(true)
    expect(res.directDownloadUrl).toBe(dlUrl)
    expect(res.requiresBrowser).toBe(false)
    expect(res.domain).toBe('tunnel5.dlproxy.uk')
  })
})

