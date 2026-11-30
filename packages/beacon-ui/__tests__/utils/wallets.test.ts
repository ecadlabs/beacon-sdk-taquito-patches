import { arrangeTopWallets, MergedWallet, mergeWallets, Wallet } from '../../src/utils/wallets'
import { desktopList, extensionList, iOSList, webList } from '../../src/ui/alert/wallet-lists'

it('keeps wallet platform links and description precedence when merging variants', () => {
  const web: Wallet = {
    id: 'web',
    key: 'example-web',
    name: 'Example',
    image: 'logo',
    description: 'Web',
    type: 'web',
    link: 'https://wallet.example',
    deepLink: 'web://'
  }
  const firefox: Wallet = {
    ...web,
    id: 'firefox',
    key: 'example-firefox',
    description: 'Extension',
    type: 'extension',
    link: 'https://addons.example',
    deepLink: 'firefox://'
  }
  const chrome: Wallet = { ...firefox, id: 'chrome', key: 'example-chrome', deepLink: 'chrome://' }
  expect(mergeWallets([web, firefox, chrome])).toEqual([
    {
      ...web,
      descriptions: ['Web', 'Extension'],
      types: ['web', 'extension', 'extension'],
      links: ['https://wallet.example', '', '', 'https://addons.example'],
      firefoxId: 'firefox',
      deepLink: 'chrome://'
    }
  ])
})

it('skips unmatched featured wallet ids without injecting undefined holes', () => {
  const makeMerged = (key: string, name: string): MergedWallet => ({
    id: key,
    key,
    name,
    image: '',
    descriptions: ['Web'],
    types: ['web'],
    links: ['https://example.com', '', '', '']
  })

  const wallets = [
    makeMerged('airgap_ios', 'AirGap'),
    makeMerged('temple_chrome', 'Temple'),
    makeMerged('kukai_web', 'Kukai'),
    makeMerged('umami_desktop', 'Umami')
  ]

  const arranged = arrangeTopWallets(wallets, ['plenty', 'kukai', 'missing', 'temple'])
  expect(arranged.every((entry) => entry !== undefined)).toBe(true)
  expect(arranged.map((entry) => entry.key)).toEqual([
    'kukai_web',
    'temple_chrome',
    'airgap_ios',
    'umami_desktop'
  ])
})

it('excludes broken or abandoned wallets and dead links from generated Tezos wallet lists', () => {
  const allKeys = [
    ...extensionList.map((w) => w.key),
    ...webList.map((w) => w.key),
    ...desktopList.map((w) => w.key),
    ...iOSList.map((w) => w.key)
  ]

  for (const removedKey of [
    'metamask_tezos_web',
    'tzsafe',
    'infinity_wallet',
    'atomex_desktop',
    'atomex_ios',
    'exodus_mobile'
  ]) {
    expect(allKeys).not.toContain(removedKey)
  }

  const airgap = iOSList.find((w) => w.key === 'airgap_ios')
  expect(airgap?.universalLink).toBe('https://airgap.it')

  const kukai = webList.find((w) => w.key === 'kukai_web')
  expect(kukai?.links.mainnet).toBe('https://wallet.kukai.app')
  expect(kukai?.links.shadownet).toBe('https://shadownet.kukai.app')
  expect(kukai?.links['tezosx-previewnet']).toBe('https://tezosx-previewnet.kukai.app')
  expect(kukai?.links.weeklynet).toBeUndefined()
  expect(kukai?.links.dailynet).toBeUndefined()
  expect(kukai?.links.seoulnet).toBeUndefined()
  expect(kukai?.links.tallinnnet).toBeUndefined()
  expect(kukai?.links['tezlink-shadownet']).toBeUndefined()
  expect(kukai?.links.ushuaianet).toBeUndefined()
})
