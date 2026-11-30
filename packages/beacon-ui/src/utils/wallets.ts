export interface Wallet {
  id: string
  key: string
  name: string
  image: string
  description: string
  type: string
  link: string
  supportedInteractionStandards?: ('wallet_connect' | 'beacon')[] // 'wallet_connect' or 'beacon'
  deepLink?: string
}

export interface MergedWallet {
  id: string
  firefoxId?: string
  key: string
  name: string
  image: string
  descriptions: string[]
  types: string[]
  links: string[]
  supportedInteractionStandards?: ('wallet_connect' | 'beacon')[] // 'wallet_connect' or 'beacon',
  tags?: string[]
  deepLink?: string
}

export enum OSLink {
  WEB,
  IOS,
  DESKTOP,
  EXTENSION
}

export function parseWallets(wallets: Wallet[]): Wallet[] {
  return wallets.map((wallet) => {
    const tokens = ['Web', 'web', 'App', 'app', 'Mobile', 'mobile']
    for (let i = 0; i < tokens.length; i++) {
      if (wallet.name.includes(tokens[i])) {
        wallet.name = wallet.name.replace(tokens[i], '')
      }
    }
    wallet.name = wallet.name.trim()

    return wallet
  })
}

function setWallet(newWallet: MergedWallet, wallet: Wallet) {
  let choice: OSLink

  switch (wallet.type) {
    case 'web':
      choice = OSLink.WEB
      break
    case 'extension':
      choice = OSLink.EXTENSION
      break
    case 'ios':
      choice = OSLink.IOS
      break
    default:
      choice = OSLink.DESKTOP
  }

  newWallet.links[choice] = wallet.type === 'ios' ? (wallet.deepLink ?? wallet.link) : wallet.link
}

export function arrangeTopWallets(arr: MergedWallet[], walletIds: string[]): MergedWallet[] {
  const idsToMoveToFront = walletIds.slice(0, 4)
  const itemsToMoveToFront: (MergedWallet | undefined)[] = []
  const itemsToSortByName: MergedWallet[] = []

  for (const item of arr) {
    let position: number | undefined
    idsToMoveToFront.some((id, index) => {
      const isWallet = item.key.startsWith(id)
      if (isWallet && itemsToMoveToFront[index] === undefined) {
        position = index

        return true
      }

      return false
    })

    if (typeof position !== 'undefined') {
      itemsToMoveToFront[position] = item
    } else {
      itemsToSortByName.push(item)
    }
  }

  itemsToSortByName.sort((a, b) => {
    if (a.name < b.name) {
      return -1
    } else if (a.name > b.name) {
      return 1
    } else {
      return 0
    }
  })

  const matchedTopWallets = itemsToMoveToFront.filter(
    (entry): entry is MergedWallet => entry !== undefined
  )

  return [...matchedTopWallets, ...itemsToSortByName]
}

export function mergeWallets(wallets: Wallet[]): MergedWallet[] {
  const mergedWallets: MergedWallet[] = []
  for (let i = 0; i < wallets.length; i++) {
    const wallet = wallets[i]
    const existing = mergedWallets.find((entry) => entry.name === wallet.name)
    if (existing) {
      if (!existing.descriptions.includes(wallet.description)) {
        setWallet(existing, wallet)
        existing.descriptions.push(wallet.description)
      }
      existing.types.push(wallet.type)
      existing.deepLink = wallet.deepLink
      existing.firefoxId = wallet.key.includes('firefox') ? wallet.id : existing.firefoxId
    } else {
      const newWallet: MergedWallet = {
        ...wallet,
        descriptions: [wallet.description],
        links: ['', '', '', ''],
        types: [wallet.type],
        firefoxId: wallet.key.includes('firefox') ? wallet.id : undefined
      }

      setWallet(newWallet, wallet)

      mergedWallets.push(newWallet)
    }
  }

  return mergedWallets
}
