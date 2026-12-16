import { extractWindowsDriveLetter, resolveConfiguredStoragePath } from '../../electron/ipc/storage'

jest.mock('../../electron/db/schema', () => ({
  __esModule: true,
  default: jest.fn(),
}))

describe('Storage drive resolution for default download location', () => {
  test('extracts drive letter from configured download folder paths on non-C drives', () => {
    expect(extractWindowsDriveLetter('D:\\Games\\ZipArcade')).toBe('D')
    expect(extractWindowsDriveLetter('e:/Downloads')).toBe('E')
    expect(extractWindowsDriveLetter('  f:\\Library  ')).toBe('F')
  })

  test('uses explicit override path before configured settings or fallback', () => {
    const readSetting = jest.fn(() => 'D:\\Games')
    const resolved = resolveConfiguredStoragePath(readSetting, 'C:\\Users\\Tester', 'E:\\Temp')
    expect(resolved).toBe('E:\\Temp')
    expect(readSetting).not.toHaveBeenCalled()
  })

  test('defaults to configured downloadDir (then extractDir) instead of C: home directory', () => {
    const settingsMap: Record<string, unknown> = {
      downloadDir: 'D:\\Games',
      extractDir: 'E:\\Extracted',
    }
    const resolvedDownload = resolveConfiguredStoragePath((k) => settingsMap[k], 'C:\\Users\\Tester')
    expect(resolvedDownload).toBe('D:\\Games')
    expect(extractWindowsDriveLetter(resolvedDownload)).toBe('D')

    const onlyExtractMap: Record<string, unknown> = {
      downloadDir: '',
      extractDir: 'E:\\Extracted',
    }
    const resolvedExtract = resolveConfiguredStoragePath((k) => onlyExtractMap[k], 'C:\\Users\\Tester')
    expect(resolvedExtract).toBe('E:\\Extracted')
    expect(extractWindowsDriveLetter(resolvedExtract)).toBe('E')
  })

  test('falls back cleanly when neither downloadDir nor extractDir is set', () => {
    const resolved = resolveConfiguredStoragePath(() => undefined, 'C:\\Users\\Tester')
    expect(resolved).toBe('C:\\Users\\Tester')
    expect(extractWindowsDriveLetter(resolved)).toBe('C')
  })
})
