export const NetworkType = {
  MAINNET: 'mainnet',
  /** @deprecated Ghostnet is succeeded by shadownet. */
  GHOSTNET: 'ghostnet',
  WEEKLYNET: 'weeklynet', // Testnet, resets every week
  DAILYNET: 'dailynet', // Testnet, resets every day
  /** @deprecated Seoulnet is succeeded by tallinnnet. */
  SEOULNET: 'seoulnet',
  SHADOWNET: 'shadownet',
  TALLINNNET: 'tallinnnet',
  TEZLINK_SHADOWNET: 'tezlink-shadownet',
  TEZOSX_PREVIEWNET: 'tezosx-previewnet',
  USHUAIANET: 'ushuaianet',
  CUSTOM: 'custom'
}

export const tezosExtensionList = [
  {
    key: 'temple_chrome',
    id: 'ookjlbkiijinhpmnjffcofjonbfbgaoc',
    name: 'Temple Wallet Chrome',
    shortName: 'Temple',
    color: '',
    logo: 'extension-temple.png',
    link: 'https://templewallet.com/'
  },
  {
    key: 'temple_firefox',
    id: '{34ac229e-1cf5-4e4c-8a77-988155c4360f}',
    name: 'Temple Wallet Firefox',
    shortName: 'Temple',
    color: '',
    logo: 'extension-temple.png',
    link: 'https://templewallet.com/'
  },
  {
    key: 'nightly_chrome',
    id: 'fiikommddbeccaoicoejoniammnalkfa',
    name: 'Nightly',
    shortName: 'Nightly',
    color: '#6067F9',
    logo: 'tezos_extension-nightly.svg',
    link: 'https://nightly.app/download'
  }
]

export const tezosWebList = [
  {
    key: 'kukai_web',
    name: 'Kukai Wallet',
    shortName: 'Kukai',
    color: '',
    logo: 'web-kukai.png',
    supportedInteractionStandards: ['wallet_connect'],
    links: {
      [NetworkType.MAINNET]: 'https://wallet.kukai.app',
      [NetworkType.SHADOWNET]: 'https://shadownet.kukai.app',
      [NetworkType.TEZOSX_PREVIEWNET]: 'https://tezosx-previewnet.kukai.app'
    }
  }
]

export const tezosDesktopList = [
  {
    key: 'umami_desktop',
    name: 'Umami',
    shortName: 'Umami',
    color: '',
    logo: 'desktop-umami.png',
    deepLink: 'umami://',
    downloadLink: 'https://umamiwallet.com/#download'
  }
]

export const tezosIosList = [
  {
    key: 'airgap_ios',
    name: 'AirGap Wallet',
    shortName: 'AirGap',
    color: 'rgb(4, 235, 204)',
    logo: 'ios-airgap.png',
    universalLink: 'https://airgap.it',
    deepLink: 'airgap-wallet://'
  },
  {
    key: 'altme_wallet',
    name: 'Altme Wallet',
    shortName: 'Altme',
    color: '',
    logo: 'altme.png',
    universalLink: 'https://app.altme.io/app/download'
  },
  {
    key: 'temple_ios',
    name: 'Temple Wallet',
    shortName: 'Temple',
    color: '',
    logo: 'ios-temple.png',
    universalLink: 'https://templewallet.com',
    deepLink: 'temple://'
  },
  {
    key: 'umami_ios',
    name: 'Umami Mobile',
    shortName: 'Umami Mobile',
    color: '',
    logo: 'desktop-umami.png',
    deepLink: 'umami://',
    universalLink: 'https://umamiwallet.com/'
  },
  {
    key: 'trust_ios',
    name: 'Trust Wallet',
    shortName: 'Trust Wallet',
    color: '',
    supportedInteractionStandards: ['wallet_connect'],
    logo: 'ios-trust.png',
    universalLink: 'https://link.trustwallet.com',
    deepLink: 'trust://'
  },
  {
    key: 'kukai_ios',
    name: 'Kukai Wallet',
    shortName: 'Kukai',
    color: '',
    logo: 'web-kukai.png',
    supportedInteractionStandards: ['wallet_connect'],
    universalLink: 'https://wallet.kukai.app',
    deepLink: 'kukai://'
  },
  {
    key: 'fireblocks_ios',
    name: 'Fireblocks Wallet',
    shortName: 'Fireblocks',
    color: '',
    logo: 'ios-fireblocks.svg',
    supportedInteractionStandards: ['wallet_connect'],
    universalLink: '',
    deepLink: undefined
  },
  {
    key: 'nightly_ios',
    name: 'Nightly',
    shortName: 'Nightly',
    color: '#6067F9',
    logo: 'tezos_ios-nightly.svg',
    supportedInteractionStandards: ['wallet_connect', 'beacon'],
    universalLink: '',
    deepLink: 'nightly://'
  }
]
